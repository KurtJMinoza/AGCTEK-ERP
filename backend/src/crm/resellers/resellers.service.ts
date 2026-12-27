import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    Logger,
    NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import type { AuthRequestUser } from '../../auth/auth.decorator'
import { FicoCompanyAccessService } from '../../fico/fico-company-access.service'
import { PrismaService } from '../../prisma/prisma.service'
import { CustomerService } from '../../sd/customer.service'
import { QuotationMailService } from '../../sd/mail.service'
import { assertCustomerExists } from '../crm-references'
import { CrmMessagesService } from '../messages/crm-messages.service'
import type {
    CreateResellerRegistrationDto,
    ListResellersQueryDto,
    UpdateResellerRegistrationDto,
} from './dto/reseller.dto'
import { allocateResellerCode } from './reseller-code'
import { CrmResellerProgramService } from './reseller-program.service'
import { CrmResellerMembershipService } from './reseller-membership.service'
import { CrmResellerPackageOrdersService } from './reseller-package-orders.service'
import { CrmResellerRebateService } from './reseller-rebate.service'
import { captureCustomerReferral } from './reseller-referrals.service'

const DEFAULT_PAGE_SIZE = 20

/** Statuses staff can set. EXPIRED is set only by the membership check. */
export type ResellerStatus = 'ACTIVE' | 'SUSPENDED' | 'TERMINATED'

/** Allowed source statuses per target. TERMINATED is final. */
const STATUS_MOVES: Record<ResellerStatus, { from: readonly string[]; verb: string }> = {
    SUSPENDED: { from: ['ACTIVE'], verb: 'Suspended' },
    ACTIVE: { from: ['SUSPENDED', 'EXPIRED'], verb: 'Reactivated' },
    TERMINATED: { from: ['ACTIVE', 'SUSPENDED', 'EXPIRED'], verb: 'Terminated' },
}

const registrationInclude = {
    tier: { select: { id: true, code: true, name: true } },
    recruiterProfile: {
        select: {
            id: true,
            resellerCode: true,
            customer: { select: { companyName: true, contactName: true } },
        },
    },
    profile: {
        select: {
            id: true,
            resellerCode: true,
            status: true,
            customerId: true,
            activatedAt: true,
            statusReason: true,
            statusChangedBy: true,
            statusChangedAt: true,
            termStartedAt: true,
            termEndsAt: true,
            tier: { select: { id: true, code: true, name: true, packageAmount: true } },
        },
    },
    packageSalesOrder: { select: { id: true, orderNumber: true, status: true, paymentStatus: true } },
    customer: { select: { id: true, customerNumber: true, companyName: true, contactName: true } },
} satisfies Prisma.CrmResellerRegistrationInclude

type RegistrationInput = CreateResellerRegistrationDto | UpdateResellerRegistrationDto

function money(value: Prisma.Decimal | string): Prisma.Decimal {
    return new Prisma.Decimal(value)
}

function presentRegistration<
    T extends {
        packageAmount: Prisma.Decimal
        discountPct: Prisma.Decimal
        rebatePct: Prisma.Decimal
        paymentAmount: Prisma.Decimal
        shippingFee: Prisma.Decimal
        verifiedAt: Date | null
    },
>(row: T) {
    return {
        ...row,
        packageAmount: row.packageAmount.toFixed(2),
        discountPct: row.discountPct.toFixed(2),
        rebatePct: row.rebatePct.toFixed(2),
        paymentAmount: row.paymentAmount.toFixed(2),
        shippingFee: row.shippingFee.toFixed(2),
        paymentVerified: Boolean(row.verifiedAt),
    }
}

@Injectable()
export class CrmResellersService {
    private readonly logger = new Logger(CrmResellersService.name)

    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
        private readonly program: CrmResellerProgramService,
        private readonly customers: CustomerService,
        private readonly messages: CrmMessagesService,
        private readonly mail: QuotationMailService,
        private readonly rebates: CrmResellerRebateService,
        private readonly packageOrders: CrmResellerPackageOrdersService,
        private readonly membership: CrmResellerMembershipService,
    ) {}

    async list(query: ListResellersQueryDto, user: AuthRequestUser) {
        await this.access.assertAccess(user, query.companyId)
        const page = query.page ?? 1
        const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE
        const search = query.search?.trim()
        const where: Prisma.CrmResellerRegistrationWhereInput = {
            companyId: query.companyId,
            ...(query.status || query.paymentUnverified
                ? { status: query.paymentUnverified ? (query.status ?? 'PENDING') : query.status }
                : {}),
            ...(query.paymentUnverified ? { verifiedAt: null } : {}),
            ...(search
                ? {
                      OR: [
                          { fullName: { contains: search, mode: 'insensitive' } },
                          { businessName: { contains: search, mode: 'insensitive' } },
                          { email: { contains: search, mode: 'insensitive' } },
                          { mobile: { contains: search } },
                          { fbAccount: { contains: search, mode: 'insensitive' } },
                          { profile: { resellerCode: { contains: search, mode: 'insensitive' } } },
                      ],
                  }
                : {}),
        }
        const [rows, total] = await this.prisma.$transaction([
            this.prisma.crmResellerRegistration.findMany({
                where,
                include: registrationInclude,
                orderBy: { createdAt: 'desc' },
                skip: (page - 1) * pageSize,
                take: pageSize,
            }),
            this.prisma.crmResellerRegistration.count({ where }),
        ])
        return { data: rows.map(presentRegistration), total, page, pageSize }
    }

    async findOne(id: string, user: AuthRequestUser) {
        const row = await this.load(id)
        await this.access.assertAccess(user, row.companyId)
        const warnings = await this.duplicateWarnings(row.companyId, row, id)
        const membership = row.profile ? await this.membership.summary(row.companyId, row.profile) : null
        return { ...presentRegistration(row), warnings, membership }
    }

    /** Active reseller display name for the registration form. Unknown codes are a 404. */
    async lookup(companyId: string, code: string, user: AuthRequestUser) {
        await this.access.assertAccess(user, companyId)
        const profile = await this.prisma.crmResellerProfile.findUnique({
            where: { companyId_resellerCode: { companyId, resellerCode: code } },
            select: {
                id: true,
                resellerCode: true,
                status: true,
                customer: { select: { companyName: true, contactName: true } },
            },
        })
        if (!profile || profile.status !== 'ACTIVE') {
            throw new NotFoundException('Active reseller not found')
        }
        return {
            id: profile.id,
            resellerCode: profile.resellerCode,
            name: profile.customer.contactName || profile.customer.companyName,
        }
    }

    async create(dto: CreateResellerRegistrationDto, user: AuthRequestUser) {
        await this.access.assertAccess(user, dto.companyId)
        const settings = await this.program.getSettings(dto.companyId, user)
        if (!settings.enabled) {
            throw new BadRequestException('The reseller program is turned off for this company')
        }
        const prepared = await this.prepare(dto.companyId, dto)
        const customerId = await this.linkedCustomer(
            dto.companyId,
            dto.customerId,
            prepared.recruiterCustomerId,
        )
        const warnings = await this.duplicateWarnings(dto.companyId, dto)
        const created = await this.prisma.$transaction(async (tx) => {
            const row = await tx.crmResellerRegistration.create({
                data: {
                    companyId: dto.companyId,
                    leadId: dto.leadId ?? null,
                    customerId,
                    fullName: dto.fullName,
                    nickname: dto.nickname,
                    businessName: dto.businessName,
                    mobile: dto.mobile,
                    email: dto.email || null,
                    fbAccount: dto.fbAccount,
                    messagingHandle: dto.messagingHandle,
                    cityProvince: dto.cityProvince,
                    address: dto.address,
                    tierId: prepared.tier.id,
                    packageAmount: prepared.tier.packageAmount,
                    discountPct: prepared.tier.discountPct,
                    rebatePct: prepared.tier.rebatePct,
                    recruiterProfileId: prepared.recruiterProfileId,
                    referralSource: dto.referralSource,
                    referralSourceOther: prepared.referralSourceOther,
                    paymentMethod: dto.paymentMethod,
                    paymentReference: prepared.paymentReference,
                    paymentAmount: prepared.tier.packageAmount,
                    preferredCourier: dto.preferredCourier,
                    deliveryAddress: dto.deliveryAddress,
                    shippingFee: prepared.shippingFee,
                    confirmedDetails: true,
                    acceptedTerms: true,
                    signedAt: new Date(),
                    status: 'PENDING',
                    createdBy: user.id,
                    updatedBy: user.id,
                },
                include: registrationInclude,
            })
            await this.messages.recordSystemOn(
                tx,
                { resellerRegistrationId: row.id },
                [
                    {
                        field: 'status',
                        from: null,
                        to: 'PENDING',
                        summary: `Registration submitted for ${prepared.tier.code}`,
                    },
                ],
                user.id,
            )
            return row
        })
        return { ...presentRegistration(created), warnings }
    }

    async update(id: string, dto: UpdateResellerRegistrationDto, user: AuthRequestUser) {
        const current = await this.load(id)
        await this.access.assertAccess(user, current.companyId)
        if (current.status !== 'PENDING') {
            throw new ConflictException('Only a pending registration can be edited')
        }
        const prepared = await this.prepare(current.companyId, dto)
        const customerId =
            dto.customerId === undefined
                ? current.customerId
                : await this.linkedCustomer(
                      current.companyId,
                      dto.customerId,
                      prepared.recruiterCustomerId,
                      id,
                  )
        const paymentChanged =
            dto.paymentMethod !== current.paymentMethod ||
            (prepared.paymentReference ?? null) !== (current.paymentReference ?? null) ||
            prepared.tier.id !== current.tierId
        const warnings = await this.duplicateWarnings(current.companyId, dto, id)
        const updated = await this.prisma.$transaction(async (tx) => {
            const result = await tx.crmResellerRegistration.updateMany({
                where: { id, status: 'PENDING', updatedAt: current.updatedAt },
                data: {
                    customerId,
                    fullName: dto.fullName,
                    nickname: dto.nickname,
                    businessName: dto.businessName,
                    mobile: dto.mobile,
                    email: dto.email || null,
                    fbAccount: dto.fbAccount,
                    messagingHandle: dto.messagingHandle,
                    cityProvince: dto.cityProvince,
                    address: dto.address,
                    tierId: prepared.tier.id,
                    packageAmount: prepared.tier.packageAmount,
                    discountPct: prepared.tier.discountPct,
                    rebatePct: prepared.tier.rebatePct,
                    recruiterProfileId: prepared.recruiterProfileId,
                    referralSource: dto.referralSource,
                    referralSourceOther: prepared.referralSourceOther,
                    paymentMethod: dto.paymentMethod,
                    paymentReference: prepared.paymentReference,
                    paymentAmount: prepared.tier.packageAmount,
                    preferredCourier: dto.preferredCourier,
                    deliveryAddress: dto.deliveryAddress,
                    shippingFee: prepared.shippingFee,
                    confirmedDetails: true,
                    acceptedTerms: true,
                    ...(paymentChanged ? { verifiedBy: null, verifiedAt: null } : {}),
                    updatedBy: user.id,
                },
            })
            if (result.count === 0) {
                throw new ConflictException('Registration changed concurrently, reload and retry')
            }
            await this.messages.recordSystemOn(
                tx,
                { resellerRegistrationId: id },
                [{ field: 'registration', from: current.updatedAt, to: new Date(), summary: 'Registration updated' }],
                user.id,
            )
            return tx.crmResellerRegistration.findUniqueOrThrow({ where: { id }, include: registrationInclude })
        })
        return { ...presentRegistration(updated), warnings }
    }

    async verifyPayment(id: string, user: AuthRequestUser) {
        const current = await this.load(id)
        await this.access.assertAccess(user, current.companyId)
        if (current.status !== 'PENDING') {
            throw new ConflictException('Only a pending registration can have its payment verified')
        }
        if (current.verifiedAt) return presentRegistration(current)
        const updated = await this.prisma.$transaction(async (tx) => {
            const result = await tx.crmResellerRegistration.updateMany({
                where: { id, status: 'PENDING', verifiedAt: null },
                data: { verifiedBy: user.id, verifiedAt: new Date(), updatedBy: user.id },
            })
            if (result.count === 0) {
                return tx.crmResellerRegistration.findUniqueOrThrow({ where: { id }, include: registrationInclude })
            }
            await this.messages.recordSystemOn(
                tx,
                { resellerRegistrationId: id },
                [{ field: 'verifiedAt', from: null, to: new Date(), summary: 'Payment verified' }],
                user.id,
            )
            return tx.crmResellerRegistration.findUniqueOrThrow({ where: { id }, include: registrationInclude })
        })
        return presentRegistration(updated)
    }

    async reject(id: string, reason: string, user: AuthRequestUser) {
        const current = await this.load(id)
        await this.access.assertAccess(user, current.companyId)
        if (current.status !== 'PENDING') {
            throw new ConflictException('Only a pending registration can be rejected')
        }
        await this.prisma.$transaction(async (tx) => {
            const result = await tx.crmResellerRegistration.updateMany({
                where: { id, status: 'PENDING' },
                data: { status: 'REJECTED', rejectedReason: reason, updatedBy: user.id },
            })
            if (result.count === 0) throw new ConflictException('Registration changed concurrently, reload and retry')
            await this.messages.recordSystemOn(
                tx,
                { resellerRegistrationId: id },
                [
                    {
                        field: 'status',
                        from: 'PENDING',
                        to: 'REJECTED',
                        summary: `Rejected: ${reason}`,
                    },
                ],
                user.id,
            )
        })
        return this.findOne(id, user)
    }

    /**
     * One transaction: SD customer, reseller profile, optional referral, status. A second call
     * returns the profile already created and does not send another welcome email.
     * Mail runs after commit; a failure is audited and leaves the approval in place.
     */
    async approve(id: string, user: AuthRequestUser) {
        const current = await this.load(id)
        await this.access.assertAccess(user, current.companyId)
        if (current.status === 'APPROVED') {
            return this.alreadyApproved(current)
        }
        if (current.status !== 'PENDING') {
            throw new ConflictException('Only a pending registration can be approved')
        }
        this.assertApprovable(current, user.id)

        const outcome = await this.prisma.$transaction(async (tx) => {
            const locked = await tx.crmResellerRegistration.findUnique({ where: { id } })
            if (!locked) throw new NotFoundException('Registration not found')
            if (locked.status === 'APPROVED') return { alreadyApproved: true as const }
            if (locked.status !== 'PENDING') {
                throw new ConflictException('Only a pending registration can be approved')
            }
            this.assertApprovable(locked, user.id)

            const customerId = await this.resolveCustomer(tx, locked, user.id)
            const taken = await tx.crmResellerProfile.findUnique({
                where: { companyId_customerId: { companyId: locked.companyId, customerId } },
                select: { resellerCode: true },
            })
            if (taken) {
                throw new ConflictException(`This customer is already reseller ${taken.resellerCode}`)
            }
            if (locked.recruiterProfileId) {
                const recruiter = await tx.crmResellerProfile.findUnique({
                    where: { id: locked.recruiterProfileId },
                    select: { customerId: true, status: true },
                })
                if (!recruiter || recruiter.status !== 'ACTIVE') {
                    throw new BadRequestException('The recruiter is no longer an active reseller')
                }
                if (recruiter.customerId === customerId) {
                    throw new BadRequestException('A customer cannot be referred by their own reseller profile')
                }
            }

            const resellerCode = await allocateResellerCode(tx, locked.companyId)
            const activatedAt = new Date()
            const profile = await tx.crmResellerProfile.create({
                data: {
                    companyId: locked.companyId,
                    customerId,
                    resellerCode,
                    tierId: locked.tierId,
                    registrationId: locked.id,
                    status: 'ACTIVE',
                    activatedAt,
                    ...(await this.membership.newTerm(tx, locked.companyId, activatedAt)),
                    createdBy: user.id,
                },
            })
            if (locked.recruiterProfileId) {
                await captureCustomerReferral(tx, {
                    customerId,
                    recruiterProfileId: locked.recruiterProfileId,
                    source: 'RESELLER_REGISTRATION',
                    capturedBy: user.id,
                })
            }
            const stamped = await tx.crmResellerRegistration.updateMany({
                where: { id, status: 'PENDING' },
                data: {
                    status: 'APPROVED',
                    customerId,
                    approvedBy: user.id,
                    approvedAt: activatedAt,
                    updatedBy: user.id,
                },
            })
            if (stamped.count === 0) {
                throw new ConflictException('Registration changed concurrently, reload and retry')
            }
            await this.messages.recordSystemOn(
                tx,
                { resellerRegistrationId: id },
                [
                    {
                        field: 'status',
                        from: 'PENDING',
                        to: 'APPROVED',
                        summary: `Approved as ${resellerCode}`,
                    },
                ],
                user.id,
            )
            return {
                alreadyApproved: false as const,
                profile,
                email: locked.email,
                fullName: locked.fullName,
            }
        })

        if (outcome.alreadyApproved) {
            const fresh = await this.load(id)
            return this.alreadyApproved(fresh)
        }

        const welcomeEmail = await this.sendWelcome(id, outcome.email, outcome.fullName, outcome.profile.resellerCode, user.id)
        const packageOrder = await this.packageOrders.ensureForRegistration(id, user.id)
        const registration = await this.load(id)
        return {
            registration: presentRegistration(registration),
            profile: {
                id: outcome.profile.id,
                resellerCode: outcome.profile.resellerCode,
                customerId: outcome.profile.customerId,
                status: outcome.profile.status,
            },
            welcomeEmail,
            packageOrder,
            alreadyApproved: false,
        }
    }

    /** Creates the package order when approval could not (no product yet, SD refused). */
    async createPackageOrder(id: string, user: AuthRequestUser) {
        const current = await this.load(id)
        await this.access.assertAccess(user, current.companyId)
        const packageOrder = await this.packageOrders.ensureForRegistration(id, user.id)
        return { registration: await this.findOne(id, user), packageOrder }
    }

    /**
     * Suspend, reactivate or terminate an approved reseller. A suspended reseller
     * gets no discount and earns no rebate, and held rebates stop releasing.
     * Termination is final and cancels every rebate not yet paid.
     */
    async changeStatus(id: string, to: ResellerStatus, reason: string, user: AuthRequestUser) {
        const current = await this.load(id)
        await this.access.assertAccess(user, current.companyId)
        const profile = current.profile
        if (!profile) {
            throw new ConflictException('Only an approved reseller has a status to change')
        }
        if (profile.status === to) return this.findOne(id, user)
        const move = STATUS_MOVES[to]
        if (!move.from.includes(profile.status)) {
            throw new ConflictException(
                profile.status === 'TERMINATED'
                    ? 'A terminated reseller cannot be changed'
                    : `${profile.status === 'EXPIRED' ? 'An' : 'A'} ${profile.status.toLowerCase()} reseller cannot be ${move.verb.toLowerCase()}`,
            )
        }

        await this.prisma.$transaction(async (tx) => {
            const now = new Date()
            const result = await tx.crmResellerProfile.updateMany({
                where: { id: profile.id, status: profile.status },
                data: {
                    status: to,
                    statusReason: reason,
                    statusChangedBy: user.id,
                    statusChangedAt: now,
                    ...(to === 'ACTIVE' && profile.status === 'EXPIRED'
                        ? await this.membership.newTerm(tx, current.companyId, now)
                        : {}),
                },
            })
            if (result.count === 0) {
                throw new ConflictException('Reseller changed concurrently, reload and retry')
            }
            let summary = `${move.verb} ${profile.resellerCode}: ${reason}`
            if (to === 'TERMINATED') {
                const cancelled = await this.rebates.cancelUnpaidForRecruiter(tx, profile.id)
                if (cancelled.count > 0) {
                    summary += ` (${cancelled.count} unpaid rebate${cancelled.count === 1 ? '' : 's'} cancelled, PHP ${cancelled.amount})`
                }
            }
            await this.messages.recordSystemOn(
                tx,
                { resellerRegistrationId: id },
                [{ field: 'resellerStatus', from: profile.status, to, summary }],
                user.id,
            )
        })
        return this.findOne(id, user)
    }

    async history(id: string, user: AuthRequestUser) {
        const row = await this.load(id)
        await this.access.assertAccess(user, row.companyId)
        return this.messages.history({ resellerRegistrationId: id })
    }

    private assertApprovable(
        row: { verifiedAt: Date | null; verifiedBy: string | null },
        approverId: string,
    ) {
        if (!row.verifiedAt || !row.verifiedBy) {
            throw new BadRequestException('Payment must be verified before approval')
        }
        if (row.verifiedBy === approverId) {
            throw new ForbiddenException('The person who verified payment cannot approve the registration')
        }
    }

    private alreadyApproved(row: Prisma.CrmResellerRegistrationGetPayload<{ include: typeof registrationInclude }>) {
        return {
            registration: presentRegistration(row),
            profile: row.profile,
            welcomeEmail: { sent: false, skippedReason: 'already_approved' },
            alreadyApproved: true,
        }
    }

    private async resolveCustomer(
        tx: Prisma.TransactionClient,
        row: { customerId: string | null; email: string | null; businessName: string; fullName: string; mobile: string },
        userId: string,
    ) {
        if (row.customerId) {
            await assertCustomerExists(tx, row.customerId)
            return row.customerId
        }
        if (row.email) {
            const byEmail = await tx.sdCustomer.findUnique({ where: { email: row.email }, select: { id: true } })
            if (byEmail) return byEmail.id
        }
        if (!row.email) {
            throw new BadRequestException('An email is required to create the SD customer')
        }
        const created = await this.customers.create(
            {
                companyName: row.businessName,
                contactName: row.fullName,
                email: row.email,
                phone: row.mobile,
                creditLimit: 0,
                createdBy: userId,
            },
            tx,
        )
        return created.id
    }

    /**
     * An existing SD customer can apply. Approval then uses that record.
     * A customer who is already a reseller, or who already has an open registration, cannot apply again.
     */
    private async linkedCustomer(
        companyId: string,
        customerId: string | null | undefined,
        recruiterCustomerId: string | null,
        excludeRegistrationId?: string,
    ) {
        const id = customerId?.trim() || null
        if (!id) return null
        await assertCustomerExists(this.prisma, id)
        if (recruiterCustomerId === id) {
            throw new BadRequestException('A customer cannot be referred by their own reseller profile')
        }
        const profile = await this.prisma.crmResellerProfile.findUnique({
            where: { companyId_customerId: { companyId, customerId: id } },
            select: { resellerCode: true },
        })
        if (profile) {
            throw new ConflictException(`This customer is already reseller ${profile.resellerCode}`)
        }
        const open = await this.prisma.crmResellerRegistration.findFirst({
            where: {
                companyId,
                customerId: id,
                status: { in: ['PENDING', 'APPROVED'] },
                ...(excludeRegistrationId ? { id: { not: excludeRegistrationId } } : {}),
            },
            select: { id: true },
        })
        if (open) throw new ConflictException('This customer already has a reseller registration')
        return id
    }

    private async prepare(companyId: string, dto: RegistrationInput) {
        if (dto.referralSource === 'OTHER' && !dto.referralSourceOther?.trim()) {
            throw new BadRequestException('Describe the referral source when it is Other')
        }
        if (dto.paymentMethod !== 'CASH' && !dto.paymentReference?.trim()) {
            throw new BadRequestException('A payment reference is required unless the method is cash')
        }
        const tier = await this.program.resolveCurrentTier(companyId, dto.tierId)
        if (dto.paymentAmount !== undefined && !money(dto.paymentAmount).equals(tier.packageAmount)) {
            throw new BadRequestException('Payment amount must match the package')
        }
        const shippingFee = money(dto.shippingFee)
        if (shippingFee.lt(0)) throw new BadRequestException('Shipping fee cannot be negative')

        let recruiterProfileId: string | null = null
        let recruiterCustomerId: string | null = null
        if (dto.referralSource === 'REFERRED_BY_RESELLER') {
            const code = dto.recruiterCode?.trim()
            if (!code) throw new BadRequestException('A recruiter Reseller ID is required')
            const recruiter = await this.prisma.crmResellerProfile.findUnique({
                where: { companyId_resellerCode: { companyId, resellerCode: code } },
                select: { id: true, status: true, customerId: true },
            })
            if (!recruiter || recruiter.status !== 'ACTIVE') {
                throw new BadRequestException('Recruiter Reseller ID is not an active reseller')
            }
            recruiterProfileId = recruiter.id
            recruiterCustomerId = recruiter.customerId
        }

        return {
            tier,
            recruiterProfileId,
            recruiterCustomerId,
            referralSourceOther: dto.referralSource === 'OTHER' ? dto.referralSourceOther!.trim() : null,
            paymentReference: dto.paymentMethod === 'CASH' ? dto.paymentReference?.trim() || null : dto.paymentReference!.trim(),
            shippingFee,
        }
    }

    private async duplicateWarnings(
        companyId: string,
        fields: { email?: string | null; mobile: string; fbAccount: string },
        excludeId?: string,
    ) {
        const warnings: string[] = []
        const notSelf: Prisma.CrmResellerRegistrationWhereInput = excludeId ? { id: { not: excludeId } } : {}
        const email = fields.email?.trim() || null
        if (email) {
            const registration = await this.prisma.crmResellerRegistration.findFirst({
                where: { companyId, email: { equals: email, mode: 'insensitive' }, ...notSelf },
                select: { id: true },
            })
            if (registration) warnings.push('Another registration already uses this email')
            const customer = await this.prisma.sdCustomer.findFirst({
                where: { email: { equals: email, mode: 'insensitive' } },
                select: { id: true },
            })
            if (customer) warnings.push('An existing customer already uses this email')
        }
        const mobileHit = await this.prisma.crmResellerRegistration.findFirst({
            where: { companyId, mobile: fields.mobile, ...notSelf },
            select: { id: true },
        })
        if (mobileHit) warnings.push('Another registration already uses this mobile number')
        const phoneHit = await this.prisma.sdCustomer.findFirst({
            where: { phone: fields.mobile },
            select: { id: true },
        })
        if (phoneHit) warnings.push('An existing customer already uses this mobile number')
        const fbHit = await this.prisma.crmResellerRegistration.findFirst({
            where: { companyId, fbAccount: { equals: fields.fbAccount, mode: 'insensitive' }, ...notSelf },
            select: { id: true },
        })
        if (fbHit) warnings.push('Another registration already uses this Facebook account')
        return warnings
    }

    private async sendWelcome(
        registrationId: string,
        email: string | null,
        fullName: string,
        resellerCode: string,
        userId: string,
    ) {
        if (!email) {
            await this.auditMail(registrationId, 'Welcome email skipped: the registration has no email address', userId)
            return { sent: false, skippedReason: 'no_email' }
        }
        try {
            const result = await this.mail.sendQuotationEmail({
                to: email,
                subject: `Your reseller ID is ${resellerCode}`,
                text: `Welcome ${fullName}. Your Reseller ID is ${resellerCode}.`,
                html: `<p>Welcome ${escapeHtml(fullName)}.</p><p>Your Reseller ID is <strong>${resellerCode}</strong>.</p>`,
                attachments: [],
            })
            if (result.sent) return { sent: true, messageId: result.messageId }
            const reason = result.error || result.skippedReason || 'not_sent'
            await this.auditMail(registrationId, `Welcome email was not sent (${reason})`, userId)
            return { sent: false, skippedReason: result.skippedReason, error: result.error }
        } catch (error) {
            const message = error instanceof Error ? error.message : 'unknown'
            this.logger.warn(`Welcome email for ${resellerCode} failed: ${message}`)
            await this.auditMail(registrationId, `Welcome email failed: ${message}`, userId)
            return { sent: false, error: message }
        }
    }

    private auditMail(registrationId: string, summary: string, userId: string) {
        return this.messages.recordSystemOn(
            this.prisma,
            { resellerRegistrationId: registrationId },
            [{ field: 'welcomeEmail', from: null, to: summary, summary }],
            userId,
        )
    }

    private async load(id: string) {
        const row = await this.prisma.crmResellerRegistration.findUnique({
            where: { id },
            include: registrationInclude,
        })
        if (!row) throw new NotFoundException('Registration not found')
        return row
    }
}

function escapeHtml(value: string) {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
}
