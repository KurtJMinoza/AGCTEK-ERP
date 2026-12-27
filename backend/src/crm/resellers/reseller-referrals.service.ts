import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { USER_ROLES } from '../../auth/auth.constants'
import type { AuthRequestUser } from '../../auth/auth.decorator'
import { FicoCompanyAccessService } from '../../fico/fico-company-access.service'
import { PrismaService } from '../../prisma/prisma.service'
import { assertCustomerExists } from '../crm-references'
import { CrmMessagesService } from '../messages/crm-messages.service'
import type { CustomerReferralSource } from './reseller.constants'
import type { PutCustomerReferralDto } from './dto/reseller.dto'

type ReferralClient = Prisma.TransactionClient | PrismaService

const referralInclude = {
    recruiterProfile: {
        select: {
            id: true,
            resellerCode: true,
            status: true,
            customerId: true,
            customer: { select: { id: true, companyName: true, contactName: true, customerNumber: true } },
        },
    },
} satisfies Prisma.CrmCustomerReferralInclude

export function isReferralAdmin(role: string | undefined): boolean {
    return role === USER_ROLES.ADMIN || role === USER_ROLES.SUPER_ADMIN
}

/**
 * One recruiter per customer per company. `capturedAt` is always the server clock.
 * Called from lead conversion with the conversion transaction, so a failure rolls the conversion back.
 */
export async function captureCustomerReferral(
    tx: ReferralClient,
    args: {
        customerId: string
        recruiterProfileId: string
        source: CustomerReferralSource
        capturedBy: string
    },
) {
    const profile = await tx.crmResellerProfile.findUnique({
        where: { id: args.recruiterProfileId },
        select: { id: true, companyId: true, customerId: true, resellerCode: true, status: true },
    })
    if (!profile || profile.status !== 'ACTIVE') {
        throw new BadRequestException('Referral requires an active reseller')
    }
    if (profile.customerId === args.customerId) {
        throw new BadRequestException('A customer cannot be referred by their own reseller profile')
    }
    const existing = await tx.crmCustomerReferral.findUnique({
        where: { companyId_customerId: { companyId: profile.companyId, customerId: args.customerId } },
    })
    if (existing) {
        if (existing.recruiterProfileId === profile.id) return existing
        throw new ConflictException('This customer already has a recruiter')
    }
    const capturedAt = new Date()
    const created = await tx.crmCustomerReferral.create({
        data: {
            companyId: profile.companyId,
            customerId: args.customerId,
            recruiterProfileId: profile.id,
            source: args.source,
            capturedBy: args.capturedBy,
            capturedAt,
        },
    })
    await tx.crmMessage.create({
        data: {
            customerReferralId: created.id,
            kind: 'SYSTEM',
            body: `Referred by ${profile.resellerCode} (${args.source})`,
            metadata: {
                field: 'recruiterProfileId',
                from: null,
                to: profile.id,
            },
            authorId: args.capturedBy,
        },
    })
    return created
}

@Injectable()
export class CrmResellerReferralsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
        private readonly messages: CrmMessagesService,
    ) {}

    async get(customerId: string, companyId: string, user: AuthRequestUser) {
        await this.access.assertAccess(user, companyId)
        await assertCustomerExists(this.prisma, customerId)
        const row = await this.prisma.crmCustomerReferral.findUnique({
            where: { companyId_customerId: { companyId, customerId } },
            include: referralInclude,
        })
        return row
    }

    /**
     * First write is allowed while the customer has no recruiter. Replacing one is admin-only,
     * must pass `override`, and is stored as ADMIN_OVERRIDE with an audit row.
     */
    async put(customerId: string, dto: PutCustomerReferralDto, user: AuthRequestUser) {
        await this.access.assertAccess(user, dto.companyId)
        await assertCustomerExists(this.prisma, customerId)
        const profile = await this.prisma.crmResellerProfile.findUnique({
            where: { companyId_resellerCode: { companyId: dto.companyId, resellerCode: dto.resellerCode } },
            select: { id: true, companyId: true, customerId: true, resellerCode: true, status: true },
        })
        if (!profile || profile.status !== 'ACTIVE') {
            throw new BadRequestException('Referral requires an active reseller')
        }
        if (profile.customerId === customerId) {
            throw new BadRequestException('A customer cannot be referred by their own reseller profile')
        }

        return this.prisma.$transaction(async (tx) => {
            const existing = await tx.crmCustomerReferral.findUnique({
                where: { companyId_customerId: { companyId: dto.companyId, customerId } },
            })
            if (!existing) {
                return captureCustomerReferral(tx, {
                    customerId,
                    recruiterProfileId: profile.id,
                    source: 'CUSTOMER_360',
                    capturedBy: user.id,
                })
            }
            if (existing.recruiterProfileId === profile.id) return existing
            if (!dto.override || !isReferralAdmin(user.role)) {
                throw new ForbiddenException('Only an administrator can change an existing referral')
            }
            const capturedAt = new Date()
            const updated = await tx.crmCustomerReferral.update({
                where: { id: existing.id },
                data: {
                    recruiterProfileId: profile.id,
                    source: 'ADMIN_OVERRIDE',
                    capturedBy: user.id,
                    capturedAt,
                },
            })
            await this.messages.recordSystemOn(
                tx,
                { customerReferralId: updated.id },
                [
                    {
                        field: 'recruiterProfileId',
                        from: existing.recruiterProfileId,
                        to: profile.id,
                        summary: `Recruiter changed to ${profile.resellerCode}`,
                    },
                ],
                user.id,
            )
            return updated
        })
    }
}
