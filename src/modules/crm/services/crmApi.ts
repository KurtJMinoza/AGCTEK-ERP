import { getSession } from 'next-auth/react'
import ErpAxiosBase from '@/services/axios/ErpAxiosBase'
import type {
    Activity,
    ActivityParent,
    ConvertLeadInput,
    ConvertLeadResult,
    CreateActivityInput,
    CreateLeadInput,
    CreateOpportunityInput,
    CreateOpportunitySalesOrderInput,
    WinOpportunityInput,
    CreateOpportunitySalesOrderResult,
    CreateTicketInput,
    CrmCadence,
    CrmPipelineMetrics,
    CrmActivityCalendar,
    CrmLeadSources,
    CrmStalled,
    CrmDashboard,
    CrmMessage,
    Customer360,
    CustomerRatingEvent,
    Lead,
    LeadListParams,
    RateCustomerInput,
    LinkedSalesOrder,
    MockEarnInput,
    MockEarnResult,
    Opportunity,
    OpportunityFeedPage,
    OpportunityListParams,
    OpportunityPipeline,
    OpportunityPipelineParams,
    OpportunityStagesConfig,
    Paginated,
    Quotation,
    QuotationLinesInput,
    Ticket,
    TicketComment,
    AttachmentParent,
    AuditEntry,
    CrmAttachment,
    CrmUserRef,
    TicketListParams,
    TicketOverrideStatus,
    TicketReturnCase,
    UpdateLeadInput,
    UpdateOpportunityInput,
    UpdateTicketInput,
    CustomerReferral,
    ResellerCompany,
    ResellerListParams,
    ResellerLookup,
    ResellerRegistration,
    ResellerRegistrationInput,
    ResellerRebate,
    ResellerStatus,
    ResellerSettings,
    ResellerTier,
    ResellerPackageOrderOutcome,
    ResellerUpgrade,
    ResellerUpgradeInput,
} from '../types'

/** CRM reads are permission-guarded too; ErpAxiosBase only attaches X-User-Id on mutations. */
async function actorHeaders() {
    const session = await getSession()
    return session?.user?.id ? { 'X-User-Id': session.user.id } : {}
}

async function get<T>(path: string, params?: object) {
    const { data } = await ErpAxiosBase.get<T>(path, {
        params,
        headers: await actorHeaders(),
    })
    return data
}

function compact<T extends object>(params?: T) {
    if (!params) return undefined
    return Object.fromEntries(
        Object.entries(params).filter(([, v]) => v !== undefined && v !== ''),
    )
}

type ApiOpportunity = Omit<Opportunity, 'amount'> & { amount: string | null }

const toOpportunity = (row: ApiOpportunity): Opportunity => ({
    ...row,
    amount: row.amount === null ? null : Number(row.amount),
})

export async function apiGetLeads(params?: LeadListParams) {
    return get<Paginated<Lead>>('/crm/leads', compact(params))
}

export async function apiCreateLead(body: CreateLeadInput) {
    const { data } = await ErpAxiosBase.post<Lead>('/crm/leads', body)
    return data
}

export async function apiUpdateLead(id: string, body: UpdateLeadInput) {
    const { data } = await ErpAxiosBase.patch<Lead>(
        `/crm/leads/${encodeURIComponent(id)}`,
        body,
    )
    return data
}

export async function apiConvertLead(id: string, body: ConvertLeadInput) {
    const { data } = await ErpAxiosBase.post<
        Omit<ConvertLeadResult, 'opportunity'> & { opportunity: ApiOpportunity }
    >(`/crm/leads/${encodeURIComponent(id)}/convert`, body)
    return {
        ...data,
        opportunity: toOpportunity(data.opportunity),
    } satisfies ConvertLeadResult
}

export async function apiGetOpportunities(params?: OpportunityListParams) {
    const result = await get<Paginated<ApiOpportunity>>(
        '/crm/opportunities',
        compact(params),
    )
    return { ...result, data: result.data.map(toOpportunity) }
}

export async function apiGetOpportunity(id: string) {
    return toOpportunity(
        await get<ApiOpportunity>(
            `/crm/opportunities/${encodeURIComponent(id)}`,
        ),
    )
}

export async function apiCreateOpportunity(body: CreateOpportunityInput) {
    const { data } = await ErpAxiosBase.post<ApiOpportunity>(
        '/crm/opportunities',
        body,
    )
    return toOpportunity(data)
}

export async function apiUpdateOpportunity(
    id: string,
    body: UpdateOpportunityInput,
) {
    const { data } = await ErpAxiosBase.patch<ApiOpportunity>(
        `/crm/opportunities/${encodeURIComponent(id)}`,
        body,
    )
    return toOpportunity(data)
}

const salesOrderPath = (opportunityId: string) =>
    `/crm/opportunities/${encodeURIComponent(opportunityId)}/sales-order`

export async function apiGetOpportunitySalesOrder(opportunityId: string) {
    return get<LinkedSalesOrder>(salesOrderPath(opportunityId))
}

async function postHandoff(path: string, body: WinOpportunityInput) {
    const { data } = await ErpAxiosBase.post<
        Omit<CreateOpportunitySalesOrderResult, 'opportunity'> & {
            opportunity: ApiOpportunity
        }
    >(path, body)
    return {
        ...data,
        opportunity: toOpportunity(data.opportunity),
    } satisfies CreateOpportunitySalesOrderResult
}

/**
 * Close as won: SD creates the order and the stage commits together; on any error the
 * opportunity keeps its stage. Idempotent (`created: false` when already won with an order).
 */
export async function apiWinOpportunity(
    opportunityId: string,
    body: WinOpportunityInput,
) {
    return postHandoff(
        `/crm/opportunities/${encodeURIComponent(opportunityId)}/win`,
        body,
    )
}

/** Retry ERP handoff for Closed Won without an order; idempotent like `apiWinOpportunity`. */
export async function apiCreateOpportunitySalesOrder(
    opportunityId: string,
    body: CreateOpportunitySalesOrderInput,
) {
    return postHandoff(salesOrderPath(opportunityId), body)
}

const quotationsPath = (opportunityId: string) =>
    `/crm/opportunities/${encodeURIComponent(opportunityId)}/quotations`

/** Newest first; SD owns the quotations. */
export async function apiGetOpportunityQuotations(opportunityId: string) {
    return get<Quotation[]>(quotationsPath(opportunityId))
}

/** New DRAFT for the opportunity's customer (Proposal / Negotiation only; also needs sd:create). */
export async function apiCreateOpportunityQuotation(
    opportunityId: string,
    body: QuotationLinesInput,
) {
    const { data } = await ErpAxiosBase.post<Quotation>(
        quotationsPath(opportunityId),
        body,
    )
    return data
}

export async function apiGetOpportunityStages() {
    return get<OpportunityStagesConfig>('/crm/opportunities/stages')
}

export async function apiGetOpportunityPipeline(
    params?: OpportunityPipelineParams,
) {
    return get<OpportunityPipeline>(
        '/crm/opportunities/pipeline',
        compact(params),
    )
}

export async function apiGetCrmDashboard(days?: number) {
    return get<CrmDashboard>('/crm/dashboard', compact({ days }))
}

export async function apiGetCrmCadence(params?: {
    scope?: 'mine' | 'all'
    assignedTo?: string
}) {
    return get<CrmCadence>('/crm/dashboard/cadence', compact(params))
}

export async function apiGetCrmPipelineMetrics(params?: {
    scope?: 'mine' | 'all'
    assignedTo?: string
    days?: number
    from?: string
    to?: string
}) {
    return get<CrmPipelineMetrics>('/crm/dashboard/pipeline', compact(params))
}

export async function apiGetCrmStalled(params?: {
    scope?: 'mine' | 'all'
    assignedTo?: string
    thresholdDays?: number
}) {
    return get<CrmStalled>('/crm/dashboard/stalled', compact(params))
}

export async function apiGetCrmLeadSources(params?: {
    scope?: 'mine' | 'all'
    assignedTo?: string
    days?: number
    from?: string
    to?: string
}) {
    return get<CrmLeadSources>('/crm/dashboard/lead-sources', compact(params))
}

const ACTIVITY_PARENT_ROOT: Record<ActivityParent['kind'], string> = {
    opportunity: '/crm/opportunities',
    ticket: '/crm/tickets',
    lead: '/crm/leads',
}

/** Lifecycle audit of a lead or ticket (who / what / when), oldest first. */
export async function apiGetAuditTrail(parent: {
    kind: 'lead' | 'ticket' | 'registration' | 'reseller-settings' | 'reseller-tier'
    id: string
    companyId?: string
}) {
    if (parent.kind === 'reseller-settings') {
        return get<AuditEntry[]>('/crm/reseller-settings/history', { companyId: parent.companyId })
    }
    if (parent.kind === 'reseller-tier') {
        return get<AuditEntry[]>(`/crm/reseller-tiers/${encodeURIComponent(parent.id)}/history`)
    }
    const root =
        parent.kind === 'lead'
            ? '/crm/leads'
            : parent.kind === 'ticket'
              ? '/crm/tickets'
              : '/crm/resellers'
    return get<AuditEntry[]>(`${root}/${encodeURIComponent(parent.id)}/history`)
}

const attachmentsPath = (parent: AttachmentParent) => {
    const root =
        parent.kind === 'ticket'
            ? '/crm/tickets'
            : parent.kind === 'registration'
              ? '/crm/resellers'
              : '/crm/opportunities'
    return `${root}/${encodeURIComponent(parent.id)}/attachments`
}

export async function apiListAttachments(parent: AttachmentParent) {
    return get<CrmAttachment[]>(attachmentsPath(parent))
}

/** Base64 JSON upload (10 MB cap); re-uploading a file name adds the next version. */
export async function apiUploadAttachment(
    parent: AttachmentParent,
    body: { fileName: string; mimeType?: string; contentBase64: string },
) {
    const { data } = await ErpAxiosBase.post<CrmAttachment>(attachmentsPath(parent), body)
    return data
}

/** Authenticated download (the file is never public). */
export async function apiDownloadAttachment(parent: AttachmentParent, attachmentId: string) {
    const { data } = await ErpAxiosBase.get<Blob>(
        `${attachmentsPath(parent)}/${encodeURIComponent(attachmentId)}/download`,
        { responseType: 'blob' },
    )
    return data
}

/** Soft delete (kept with who / when); needs delete rights on the record. */
export async function apiRemoveAttachment(parent: AttachmentParent, attachmentId: string) {
    await ErpAxiosBase.delete(`${attachmentsPath(parent)}/${encodeURIComponent(attachmentId)}`)
}

/** Active users for owner pickers (any CRM read access); at most 50, filtered by `search`. */
export async function apiListCrmUsers(search?: string) {
    return get<CrmUserRef[]>('/crm/users', compact({ search }))
}

const activitiesPath = (parent: ActivityParent) =>
    `${ACTIVITY_PARENT_ROOT[parent.kind]}/${encodeURIComponent(parent.id)}/activities`

export async function apiGetActivities(parent: ActivityParent) {
    return get<Activity[]>(activitiesPath(parent))
}

/** Cross-parent calendar feed (`from` / `to` ISO instants). */
export async function apiGetCrmActivityCalendar(params: {
    from: string
    to: string
    scope?: 'mine' | 'all'
    assignedTo?: string
    includeDone?: boolean
}) {
    return get<CrmActivityCalendar>('/crm/activities', compact(params))
}

export async function apiCreateActivity(
    parent: ActivityParent,
    body: CreateActivityInput,
) {
    const { data } = await ErpAxiosBase.post<Activity>(
        activitiesPath(parent),
        body,
    )
    return data
}

/** `next` schedules a follow-up in the same transaction as the completion. */
export async function apiCompleteActivity(
    parent: ActivityParent,
    activityId: string,
    next?: CreateActivityInput,
) {
    const { data } = await ErpAxiosBase.post<{
        completed: Activity
        next: Activity | null
    }>(
        `${activitiesPath(parent)}/${encodeURIComponent(activityId)}/complete`,
        next ? { next } : {},
    )
    return data
}

const feedPath = (opportunityId: string) =>
    `/crm/opportunities/${encodeURIComponent(opportunityId)}/feed`

/** Merged chatter feed: notes + SYSTEM audit + activities + SD quotations + sales-order link. */
export async function apiGetOpportunityFeed(
    opportunityId: string,
    params?: { cursor?: string; limit?: number },
) {
    return get<OpportunityFeedPage>(feedPath(opportunityId), compact(params))
}

export async function apiCreateOpportunityNote(
    opportunityId: string,
    body: string,
) {
    const { data } = await ErpAxiosBase.post<CrmMessage>(
        `/crm/opportunities/${encodeURIComponent(opportunityId)}/notes`,
        { body },
    )
    return data
}

export async function apiDeleteOpportunityNote(
    opportunityId: string,
    noteId: string,
) {
    const { data } = await ErpAxiosBase.delete<{
        id: string
        deletedAt: string
    }>(
        `/crm/opportunities/${encodeURIComponent(opportunityId)}/notes/${encodeURIComponent(noteId)}`,
    )
    return data
}

export async function apiUpdateOpportunityNote(
    opportunityId: string,
    noteId: string,
    body: string,
) {
    const { data } = await ErpAxiosBase.patch<CrmMessage>(
        `/crm/opportunities/${encodeURIComponent(opportunityId)}/notes/${encodeURIComponent(noteId)}`,
        { body },
    )
    return data
}

export async function apiGetTickets(params?: TicketListParams) {
    return get<Paginated<Ticket>>('/crm/tickets', compact(params))
}

export async function apiCreateTicket(body: CreateTicketInput) {
    const { data } = await ErpAxiosBase.post<Ticket>('/crm/tickets', body)
    return data
}

export async function apiUpdateTicket(id: string, body: UpdateTicketInput) {
    const { data } = await ErpAxiosBase.patch<Ticket>(
        `/crm/tickets/${encodeURIComponent(id)}`,
        body,
    )
    return data
}

export async function apiGetTicket(id: string) {
    return get<Ticket>(`/crm/tickets/${encodeURIComponent(id)}`)
}

/** Opens (or returns) the CRM case for an SD customer return. */
export async function apiOpenReturnCase(returnRequestId: string) {
    const { data } = await ErpAxiosBase.post<{ ticket: Ticket; created: boolean }>(
        `/crm/tickets/from-return/${encodeURIComponent(returnRequestId)}`,
    )
    return data
}

export async function apiGetTicketReturn(ticketId: string) {
    return get<TicketReturnCase>(`/crm/tickets/${encodeURIComponent(ticketId)}/return`)
}

/** Agent approves the linked return with the customer's resolution; SD applies it. */
export async function apiApproveTicketReturn(ticketId: string) {
    const { data } = await ErpAxiosBase.post<TicketReturnCase>(
        `/crm/tickets/${encodeURIComponent(ticketId)}/return/approve`,
    )
    return data
}

/** Agent rejects the linked return; SD records the reason. */
export async function apiRejectTicketReturn(ticketId: string, reason: string) {
    const { data } = await ErpAxiosBase.post<TicketReturnCase>(
        `/crm/tickets/${encodeURIComponent(ticketId)}/return/reject`,
        { reason },
    )
    return data
}

/** Ends a return case before SD / finance settle the return (crm.ticket-overrides; reason kept on the case). */
export async function apiOverrideTicketStatus(
    ticketId: string,
    status: TicketOverrideStatus,
    reason: string,
) {
    const { data } = await ErpAxiosBase.post<Ticket>(
        `/crm/tickets/${encodeURIComponent(ticketId)}/status-override`,
        { status, reason },
    )
    return data
}

export async function apiGetTicketComments(ticketId: string) {
    return get<TicketComment[]>(
        `/crm/tickets/${encodeURIComponent(ticketId)}/comments`,
    )
}

export async function apiAddTicketComment(ticketId: string, body: string) {
    const { data } = await ErpAxiosBase.post<TicketComment>(
        `/crm/tickets/${encodeURIComponent(ticketId)}/comments`,
        { body },
    )
    return data
}

/** Demo / staging only; the server refuses it (403) unless LOYALTY_MOCK_ACCRUAL=true (never in production). */
export async function apiMockEarnLoyalty(customerId: string, body: MockEarnInput) {
    const { data } = await ErpAxiosBase.post<MockEarnResult>(
        `/crm/customers/${encodeURIComponent(customerId)}/loyalty/mock-earn`,
        body,
    )
    return data
}

export async function apiGetCustomer360(customerId: string, companyId?: string) {
    const result = await get<
        Omit<Customer360, 'opportunities'> & { opportunities: ApiOpportunity[] }
    >(`/crm/customers/${encodeURIComponent(customerId)}/360`, companyId ? { companyId } : undefined)
    return {
        ...result,
        orderCompanies: result.orderCompanies ?? [],
        unassignedOrderCount: result.unassignedOrderCount ?? 0,
        orderMatchCount: result.orderMatchCount ?? result.summary.salesOrders ?? result.orders.length,
        opportunities: result.opportunities.map(toOpportunity),
    }
}

/** POST /crm/customers/:id/ratings — append rating history and update CRM profile snapshot. */
export async function apiRateCustomer(customerId: string, body: RateCustomerInput) {
    const { data } = await ErpAxiosBase.post<CustomerRatingEvent>(
        `/crm/customers/${encodeURIComponent(customerId)}/ratings`,
        body,
    )
    return data
}

export async function apiListResellerCompanies() {
    return get<ResellerCompany[]>('/crm/resellers/companies')
}

export async function apiListResellerSettingsCompanies() {
    return get<ResellerCompany[]>('/crm/reseller-settings/companies')
}

export async function apiGetResellers(params: ResellerListParams) {
    return get<Paginated<ResellerRegistration>>('/crm/resellers', compact(params))
}

export async function apiGetReseller(id: string) {
    return get<ResellerRegistration>(`/crm/resellers/${encodeURIComponent(id)}`)
}

export async function apiLookupReseller(companyId: string, code: string) {
    return get<ResellerLookup>('/crm/resellers/lookup', { companyId, code })
}

export async function apiCreateReseller(body: ResellerRegistrationInput) {
    const { data } = await ErpAxiosBase.post<ResellerRegistration>('/crm/resellers', body)
    return data
}

export async function apiUpdateReseller(id: string, body: ResellerRegistrationInput) {
    const { data } = await ErpAxiosBase.patch<ResellerRegistration>(
        `/crm/resellers/${encodeURIComponent(id)}`,
        body,
    )
    return data
}

export async function apiVerifyResellerPayment(id: string) {
    const { data } = await ErpAxiosBase.post<ResellerRegistration>(
        `/crm/resellers/${encodeURIComponent(id)}/verify-payment`,
        {},
    )
    return data
}

export async function apiApproveReseller(id: string) {
    const { data } = await ErpAxiosBase.post<{
        registration: ResellerRegistration
        profile: { id: string; resellerCode: string; customerId: string; status: string } | null
        welcomeEmail: { sent: boolean; skippedReason?: string; error?: string }
        packageOrder?: ResellerPackageOrderOutcome
        alreadyApproved: boolean
    }>(`/crm/resellers/${encodeURIComponent(id)}/approve`, {})
    return data
}

export async function apiRejectReseller(id: string, reason: string) {
    const { data } = await ErpAxiosBase.post<ResellerRegistration>(
        `/crm/resellers/${encodeURIComponent(id)}/reject`,
        { reason },
    )
    return data
}

/** EXPIRED is set only by the membership check. */
export type StaffResellerStatus = Exclude<ResellerStatus, 'EXPIRED'>

const RESELLER_STATUS_ACTIONS = {
    SUSPENDED: 'suspend',
    ACTIVE: 'reactivate',
    TERMINATED: 'terminate',
} as const satisfies Record<StaffResellerStatus, string>

export async function apiChangeResellerStatus(id: string, to: StaffResellerStatus, reason: string) {
    const { data } = await ErpAxiosBase.post<ResellerRegistration>(
        `/crm/resellers/${encodeURIComponent(id)}/${RESELLER_STATUS_ACTIONS[to]}`,
        { reason },
    )
    return data
}

export async function apiCreateResellerPackageOrder(id: string) {
    const { data } = await ErpAxiosBase.post<{
        registration: ResellerRegistration
        packageOrder: ResellerPackageOrderOutcome
    }>(`/crm/resellers/${encodeURIComponent(id)}/package-order`, {})
    return data
}

const upgradePath = (id: string, upgradeId?: string) =>
    `/crm/resellers/${encodeURIComponent(id)}/upgrades` +
    (upgradeId ? `/${encodeURIComponent(upgradeId)}` : '')

export async function apiListResellerUpgrades(id: string) {
    return get<ResellerUpgrade[]>(upgradePath(id))
}

export async function apiRequestResellerUpgrade(id: string, body: ResellerUpgradeInput) {
    const { data } = await ErpAxiosBase.post<ResellerUpgrade>(upgradePath(id), body)
    return data
}

export async function apiVerifyResellerUpgradePayment(id: string, upgradeId: string) {
    const { data } = await ErpAxiosBase.post<ResellerUpgrade>(
        `${upgradePath(id, upgradeId)}/verify-payment`,
        {},
    )
    return data
}

export async function apiApproveResellerUpgrade(id: string, upgradeId: string) {
    const { data } = await ErpAxiosBase.post<{
        upgrade: ResellerUpgrade
        order: ResellerPackageOrderOutcome
        alreadyApproved: boolean
    }>(`${upgradePath(id, upgradeId)}/approve`, {})
    return data
}

export async function apiCloseResellerUpgrade(
    id: string,
    upgradeId: string,
    action: 'reject' | 'cancel',
    reason: string,
) {
    const { data } = await ErpAxiosBase.post<ResellerUpgrade>(
        `${upgradePath(id, upgradeId)}/${action}`,
        { reason },
    )
    return data
}

export async function apiCreateResellerUpgradeOrder(id: string, upgradeId: string) {
    const { data } = await ErpAxiosBase.post<{
        upgrade: ResellerUpgrade
        order: ResellerPackageOrderOutcome
    }>(`${upgradePath(id, upgradeId)}/order`, {})
    return data
}

export async function apiGetResellerSettings(companyId: string) {
    return get<ResellerSettings>('/crm/reseller-settings', { companyId })
}

export async function apiUpdateResellerSettings(
    companyId: string,
    body: Omit<ResellerSettings, 'id' | 'companyId'>,
) {
    const { data } = await ErpAxiosBase.put<ResellerSettings>('/crm/reseller-settings', {
        companyId,
        ...body,
    })
    return data
}

export async function apiListResellerRebates(registrationId: string) {
    return get<ResellerRebate[]>('/crm/resellers/' + encodeURIComponent(registrationId) + '/rebates')
}

export async function apiListResellerTiers(companyId: string) {
    return get<ResellerTier[]>('/crm/reseller-tiers', { companyId })
}

/** Tiers visible to anyone who can register a reseller (does not require settings access). */
export async function apiListRegistrationTiers(companyId: string) {
    return get<ResellerTier[]>('/crm/resellers/tiers', { companyId })
}

export async function apiGetResellerProgram(companyId: string) {
    return get<ResellerSettings>('/crm/resellers/program', { companyId })
}

export async function apiCreateResellerTier(body: {
    companyId: string
    code: string
    name: string
    packageAmount: string
    discountPct: string
    rebatePct: string
    packageProductId?: string | null
    upgradeProductId?: string | null
}) {
    const { data } = await ErpAxiosBase.post<ResellerTier>('/crm/reseller-tiers', body)
    return data
}

export async function apiUpdateResellerTier(
    id: string,
    body: Partial<
        Pick<
            ResellerTier,
            | 'name'
            | 'packageAmount'
            | 'discountPct'
            | 'rebatePct'
            | 'isActive'
            | 'packageProductId'
            | 'upgradeProductId'
        >
    >,
) {
    const { data } = await ErpAxiosBase.patch<ResellerTier>(
        `/crm/reseller-tiers/${encodeURIComponent(id)}`,
        body,
    )
    return data
}

export async function apiGetCustomerReferral(customerId: string, companyId: string) {
    return get<CustomerReferral>(`/crm/customers/${encodeURIComponent(customerId)}/referral`, {
        companyId,
    })
}

export async function apiPutCustomerReferral(
    customerId: string,
    body: { companyId: string; resellerCode: string; override?: boolean },
) {
    const { data } = await ErpAxiosBase.put<Exclude<CustomerReferral, null>>(
        `/crm/customers/${encodeURIComponent(customerId)}/referral`,
        body,
    )
    return data
}
