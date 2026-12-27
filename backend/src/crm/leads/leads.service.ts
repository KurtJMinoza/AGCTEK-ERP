import {
    BadRequestException,
    ConflictException,
    Injectable,
    Logger,
    NotFoundException,
    Optional,
} from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'
import { Prisma } from '@prisma/client'
import { PermissionsService } from '../../permissions/permissions.service'
import { PrismaService } from '../../prisma/prisma.service'
import { OCULAR_EVENTS, type OcularLeadCapturedEvent } from '../../scm/trips/ocular-trip.events'
import { CustomerService } from '../../sd/customer.service'
import type { CreateCustomerDto } from '../../sd/dto/customer.dto'
import { CrmActivitiesService } from '../activities/activities.service'
import {
    assertCustomerExists,
    assertUserExists,
    CRM_CUSTOMER_SUMMARY_SELECT,
} from '../crm-references'
import { CrmOpportunitiesService } from '../opportunities/opportunities.service'
import { CrmMessagesService, fieldChanges } from '../messages/crm-messages.service'
import { captureCustomerReferral } from '../resellers/reseller-referrals.service'
import {
    ConvertLeadDto,
    CreateLeadDto,
    LeadStatus,
    ListLeadsQueryDto,
    UpdateLeadDto,
} from './dto/lead.dto'

const DEFAULT_PAGE_SIZE = 20

/**
 * Status moves via PATCH. CONVERTED is reachable only through `convert()` and is terminal;
 * LOST and UNQUALIFIED leads may be re-engaged.
 */
export const LEAD_TRANSITIONS: Record<LeadStatus, readonly LeadStatus[]> = {
    NEW: ['CONTACTED', 'QUALIFIED', 'UNQUALIFIED', 'LOST'],
    CONTACTED: ['QUALIFIED', 'UNQUALIFIED', 'LOST'],
    QUALIFIED: ['UNQUALIFIED', 'LOST'],
    UNQUALIFIED: ['CONTACTED', 'LOST'],
    CONVERTED: [],
    LOST: ['CONTACTED'],
}

/** LOST and UNQUALIFIED leads must be re-engaged (→ CONTACTED) before converting. */
export const CONVERTIBLE_LEAD_STATUSES: ReadonlySet<string> = new Set<LeadStatus>([
    'NEW',
    'CONTACTED',
    'QUALIFIED',
])

/** Lifecycle fields kept in the lead audit trail (SYSTEM rows). */
const LEAD_AUDITED_FIELDS = [
    'status',
    'assignedTo',
    'customerId',
    'source',
    'score',
    'referredByProfileId',
] as const

const leadInclude = {
    customer: { select: CRM_CUSTOMER_SUMMARY_SELECT },
    referredByProfile: {
        select: {
            id: true,
            resellerCode: true,
            status: true,
            customer: { select: { companyName: true, contactName: true } },
        },
    },
} satisfies Prisma.CrmLeadInclude

@Injectable()
export class CrmLeadsService {
    private readonly logger = new Logger(CrmLeadsService.name)

    constructor(
        private readonly prisma: PrismaService,
        private readonly opportunities: CrmOpportunitiesService,
        private readonly activities: CrmActivitiesService,
        private readonly customers: CustomerService,
        private readonly permissions: PermissionsService,
        private readonly messages: CrmMessagesService,
        /** Optional so unit specs can build the service without the event bus. */
        @Optional() private readonly events?: EventEmitter2,
    ) {}

    async list(query: ListLeadsQueryDto) {
        const page = query.page ?? 1
        const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE
        const search = query.search?.trim()
        const where: Prisma.CrmLeadWhereInput = {
            ...(query.status ? { status: query.status } : {}),
            ...(query.source ? { source: query.source } : {}),
            ...(query.assignedTo ? { assignedTo: query.assignedTo } : {}),
            ...(query.customerId ? { customerId: query.customerId } : {}),
            ...(query.createdFrom ? { createdAt: { gte: query.createdFrom } } : {}),
            ...(search
                ? {
                      OR: [
                          { name: { contains: search, mode: 'insensitive' } },
                          { email: { contains: search, mode: 'insensitive' } },
                          { phone: { contains: search } },
                      ],
                  }
                : {}),
        }

        const [data, total] = await this.prisma.$transaction([
            this.prisma.crmLead.findMany({
                where,
                include: leadInclude,
                orderBy: { createdAt: 'desc' },
                skip: (page - 1) * pageSize,
                take: pageSize,
            }),
            this.prisma.crmLead.count({ where }),
        ])
        return { data: await this.activities.withNextActivityFor('lead', data), total, page, pageSize }
    }

    async findOne(id: string) {
        const lead = await this.prisma.crmLead.findUnique({
            where: { id },
            include: leadInclude,
        })
        if (!lead) throw new NotFoundException('Lead not found')
        return lead
    }

    async create(dto: CreateLeadDto, userId: string) {
        if (dto.customerId) await assertCustomerExists(this.prisma, dto.customerId)
        if (dto.assignedTo) await assertUserExists(this.prisma, dto.assignedTo)
        if (dto.originTripStopId) await this.assertOcularStopOpen(dto.originTripStopId)
        const source = dto.originTripStopId ? 'OCULAR' : (dto.source ?? 'OTHER')
        await this.assertReferralProfile(dto.referredByProfileId, source)

        const lead = await this.prisma.$transaction(async (tx) => {
            const lead = await tx.crmLead.create({
                data: {
                    name: dto.name,
                    email: dto.email ?? null,
                    phone: dto.phone ?? null,
                    source,
                    originTripStopId: dto.originTripStopId ?? null,
                    customerId: dto.customerId ?? null,
                    assignedTo: dto.assignedTo ?? null,
                    score: dto.score ?? null,
                    referredByProfileId: dto.referredByProfileId ?? null,
                    createdBy: userId,
                    updatedBy: userId,
                },
                include: leadInclude,
            })
            await this.messages.recordSystemOn(
                tx,
                { leadId: lead.id },
                [{ field: 'status', from: null, to: lead.status, summary: `Lead created (source ${lead.source})` }],
                userId,
            )
            return lead
        })

        if (dto.originTripStopId) {
            // SCM links the stop; a failure here must not undo the captured lead.
            try {
                await this.events?.emitAsync(OCULAR_EVENTS.LEAD_CAPTURED, {
                    leadId: lead.id,
                    tripStopId: dto.originTripStopId,
                } satisfies OcularLeadCapturedEvent)
            } catch (err) {
                this.logger.warn(
                    `Lead ${lead.id} captured at stop ${dto.originTripStopId} but SCM could not link it: ${
                        err instanceof Error ? err.message : String(err)
                    }`,
                )
            }
        }
        return lead
    }

    /** A recruiter is stored only on a REFERRAL lead, and only when that reseller is active. */
    private async assertReferralProfile(profileId: string | null | undefined, source: string) {
        if (!profileId) return
        if (source !== 'REFERRAL') {
            throw new BadRequestException('A reseller referral can only be set when the lead source is REFERRAL')
        }
        const profile = await this.prisma.crmResellerProfile.findUnique({
            where: { id: profileId },
            select: { status: true },
        })
        if (!profile || profile.status !== 'ACTIVE') {
            throw new BadRequestException('Referral requires an active reseller')
        }
    }

    /** Read-only check of the SCM stop (owned by SCM): it must exist, be an ocular stop, and have no lead yet. */
    private async assertOcularStopOpen(tripStopId: string) {
        const stop = await this.prisma.tripStop.findUnique({
            where: { id: tripStopId },
            select: { createdLeadId: true, stopType: true, trip: { select: { purpose: true } } },
        })
        if (!stop || stop.trip.purpose !== 'OCULAR') {
            throw new BadRequestException('Ocular trip stop not found')
        }
        // SHIP = pickup point; leads are captured at dropoff points (the visits).
        if (stop.stopType === 'SHIP') {
            throw new BadRequestException('Leads are captured at dropoff points, not pickup points')
        }
        if (stop.createdLeadId) {
            throw new ConflictException('A lead was already captured at this stop')
        }
    }

    async update(id: string, dto: UpdateLeadDto, userId: string) {
        const current = await this.findOne(id)
        if (current.status === 'CONVERTED') {
            throw new ConflictException('Converted leads are read-only')
        }

        const data: Prisma.CrmLeadUncheckedUpdateManyInput = { updatedBy: userId }
        if (dto.name !== undefined) data.name = dto.name
        if (dto.email !== undefined) data.email = dto.email
        if (dto.phone !== undefined) data.phone = dto.phone
        if (dto.source !== undefined) data.source = dto.source
        if (dto.score !== undefined) data.score = dto.score
        if (dto.customerId !== undefined) {
            if (dto.customerId) await assertCustomerExists(this.prisma, dto.customerId)
            data.customerId = dto.customerId
        }
        if (dto.assignedTo !== undefined) {
            if (dto.assignedTo) await assertUserExists(this.prisma, dto.assignedTo)
            data.assignedTo = dto.assignedTo
        }
        const nextSource = (dto.source ?? current.source) as string
        if (nextSource !== 'REFERRAL') {
            if (current.referredByProfileId || dto.referredByProfileId) data.referredByProfileId = null
        } else if (dto.referredByProfileId !== undefined) {
            data.referredByProfileId = dto.referredByProfileId
        }
        const nextReferral =
            data.referredByProfileId !== undefined ? data.referredByProfileId : current.referredByProfileId
        await this.assertReferralProfile(
            typeof nextReferral === 'string' ? nextReferral : null,
            nextSource,
        )

        if (dto.status !== undefined && dto.status !== current.status) {
            if (dto.status === 'CONVERTED') {
                throw new BadRequestException(
                    'Use POST /crm/leads/:id/convert to convert a lead into an opportunity',
                )
            }
            const from = current.status as LeadStatus
            if (!LEAD_TRANSITIONS[from]?.includes(dto.status)) {
                throw new BadRequestException(
                    `Cannot move lead from ${current.status} to ${dto.status}`,
                )
            }
            data.status = dto.status
        }

        if (Object.keys(data).length === 1) {
            throw new BadRequestException('No changes supplied')
        }

        const changes = fieldChanges(current, data, LEAD_AUDITED_FIELDS)
        await this.prisma.$transaction(async (tx) => {
            const result = await tx.crmLead.updateMany({
                where: { id, status: current.status, updatedAt: current.updatedAt },
                data,
            })
            if (result.count === 0) {
                throw new ConflictException('Lead changed concurrently, reload and retry')
            }
            await this.messages.recordSystemOn(tx, { leadId: id }, changes, userId)
        })
        return this.findOne(id)
    }

    /**
     * Lead → Opportunity in one transaction: resolve the SdCustomer (link, or create through
     * SD's CustomerService — CRM keeps no customer master), mark the lead CONVERTED, create the
     * opportunity (stage gates apply) and relink the lead's activities to it.
     */
    async convert(id: string, dto: ConvertLeadDto, user: { id: string; role: string }) {
        const lead = await this.findOne(id)
        if (lead.status === 'CONVERTED') {
            throw new ConflictException('Lead is already converted')
        }
        if (!CONVERTIBLE_LEAD_STATUSES.has(lead.status)) {
            throw new ConflictException(
                `A ${lead.status} lead cannot be converted; move it back to CONTACTED first`,
            )
        }
        if (dto.customerId && dto.newCustomer) {
            throw new BadRequestException('Provide either customerId or newCustomer, not both')
        }
        if (lead.customerId && dto.newCustomer) {
            throw new BadRequestException('Lead is already linked to an SD customer')
        }
        if (lead.customerId && dto.customerId && dto.customerId !== lead.customerId) {
            throw new BadRequestException('Lead is linked to a different SD customer')
        }

        const linkedCustomerId = dto.customerId ?? lead.customerId
        let newCustomer: CreateCustomerDto | null = null
        if (dto.newCustomer) {
            await this.permissions.assertPermission({ role: user.role }, 'sd.customer-master', 'create')
            const email = dto.newCustomer.email ?? lead.email
            if (!email) {
                throw new BadRequestException('An email is required to create the SD customer')
            }
            newCustomer = {
                companyName: dto.newCustomer.companyName,
                contactName: dto.newCustomer.contactName ?? lead.name,
                email,
                phone: dto.newCustomer.phone ?? lead.phone ?? undefined,
                // SD owns credit; a new account starts without a limit until SD sets one.
                creditLimit: 0,
                createdBy: user.id,
            }
        } else if (!linkedCustomerId) {
            throw new BadRequestException(
                'Link an existing SD customer or provide newCustomer to convert the lead',
            )
        }

        const opportunity = dto.opportunity ?? {}
        const result = await this.prisma.$transaction(async (tx) => {
            let customerId = linkedCustomerId
            if (newCustomer) {
                customerId = (await this.customers.create(newCustomer, tx)).id
            } else {
                await assertCustomerExists(tx, customerId!)
            }

            const updated = await tx.crmLead.updateMany({
                where: { id, status: lead.status, updatedAt: lead.updatedAt },
                data: { status: 'CONVERTED', customerId, updatedBy: user.id },
            })
            if (updated.count === 0) {
                throw new ConflictException('Lead changed concurrently, reload and retry')
            }

            const created = await this.opportunities.create(
                {
                    customerId: customerId!,
                    leadId: id,
                    name: opportunity.name ?? lead.name,
                    amount: opportunity.amount,
                    currency: opportunity.currency,
                    stage: opportunity.stage,
                    expectedCloseDate: opportunity.expectedCloseDate,
                    // Every opportunity has an owner: the chosen one, the lead's, or whoever converts it.
                    assignedTo: opportunity.assignedTo ?? lead.assignedTo ?? user.id,
                },
                user.id,
                tx,
            )
            const activitiesMoved = await this.activities.reparentLeadActivities(
                id,
                created.id,
                tx,
            )
            if (lead.referredByProfileId) {
                await captureCustomerReferral(tx, {
                    customerId: customerId!,
                    recruiterProfileId: lead.referredByProfileId,
                    source: 'LEAD_CONVERSION',
                    capturedBy: user.id,
                })
            }
            await this.messages.recordSystemOn(
                tx,
                { leadId: id },
                [
                    {
                        field: 'status',
                        from: lead.status,
                        to: 'CONVERTED',
                        summary: `Converted to opportunity "${created.name}"${newCustomer ? ' with a new SD customer' : ''}`,
                    },
                ],
                user.id,
            )
            return { opportunityId: created.id, customerId: customerId!, activitiesMoved }
        })

        return {
            lead: await this.findOne(id),
            opportunity: await this.opportunities.findOne(result.opportunityId),
            customer: { id: result.customerId, created: newCustomer !== null },
            activitiesMoved: result.activitiesMoved,
        }
    }
}
