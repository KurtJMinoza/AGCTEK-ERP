import type { ProductLineInput } from '@/modules/sd/services/quotationService'

export type Paginated<T> = {
    data: T[]
    total: number
    page: number
    pageSize: number
}

export type PageParams = {
    page?: number
    pageSize?: number
}

/** SD-owned customer master, as referenced by CRM records. */
export type CrmCustomerRef = {
    id: string
    customerNumber: string
    companyName: string
    contactName: string
    status: string
    /** SD billing currency; absent on older payloads. */
    currency?: string
}

export const LEAD_STATUSES = [
    'NEW',
    'CONTACTED',
    'QUALIFIED',
    'UNQUALIFIED',
    'CONVERTED',
    'LOST',
] as const
export type LeadStatus = (typeof LEAD_STATUSES)[number]

export const LEAD_SOURCES = [
    'WEBSITE',
    'REFERRAL',
    'WALK_IN',
    'CAMPAIGN',
    'EVENT',
    'COLD_CALL',
    'OCULAR',
    'OTHER',
] as const
export type LeadSource = (typeof LEAD_SOURCES)[number]

export type Lead = {
    id: string
    customerId: string | null
    customer: CrmCustomerRef | null
    name: string
    email: string | null
    phone: string | null
    source: LeadSource
    /** SCM ocular-trip stop where the lead was captured (source OCULAR). */
    originTripStopId?: string | null
    status: LeadStatus
    assignedTo: string | null
    score: number | null
    referredByProfileId?: string | null
    referredByProfile?: {
        id: string
        resellerCode: string
        status: string
        customer: { companyName: string; contactName: string }
    } | null
    createdAt: string
    updatedAt: string
    /** Present on list payloads. */
    nextActivityStatus?: NextActivityStatus
    nextActivityDueAt?: string | null
    completedActivityCount?: number
}

/** Leads accept activities from intake on; a converted lead's follow-ups live on its opportunity. */
export const leadAcceptsActivities = (status: LeadStatus) => status !== 'CONVERTED'

export type LeadListParams = PageParams & {
    search?: string
    status?: LeadStatus
    source?: LeadSource
    customerId?: string
    /** ISO instant; created at or after. */
    createdFrom?: string
}

/** OVERDUE = records still accepting activities with an open activity past due. */
export type ActivityFilter = 'OVERDUE'

export type CreateLeadInput = {
    name: string
    email?: string
    phone?: string
    source?: LeadSource
    customerId?: string
    score?: number
    /** Capture from an SCM ocular stop: forces source OCULAR and links the stop. */
    originTripStopId?: string
    /** Active reseller profile. Only sent when source is REFERRAL. */
    referredByProfileId?: string
}

export type UpdateLeadInput = {
    name?: string
    email?: string | null
    phone?: string | null
    source?: LeadSource
    status?: LeadStatus
    customerId?: string | null
    score?: number | null
    referredByProfileId?: string | null
}

/** Leads in these statuses can be converted; LOST / UNQUALIFIED must be re-engaged first. */
export const CONVERTIBLE_LEAD_STATUSES: readonly LeadStatus[] = [
    'NEW',
    'CONTACTED',
    'QUALIFIED',
]

export type ConvertLeadInput = {
    /** Link an existing SD customer (omit when the lead is already linked). */
    customerId?: string
    /** Ask SD to create the customer; requires sd:create. */
    newCustomer?: {
        companyName: string
        contactName?: string
        email?: string
        phone?: string
    }
    opportunity?: {
        name?: string
        amount?: number
        currency?: string
        stage?: (typeof OPPORTUNITY_OPEN_STAGES)[number]
        expectedCloseDate?: string
        /** Defaults to the lead's owner, then to the user converting. */
        assignedTo?: string
    }
}

export const OPPORTUNITY_OPEN_STAGES = [
    'PROSPECTING',
    'QUALIFICATION',
    'PROPOSAL',
    'NEGOTIATION',
] as const
export const OPPORTUNITY_STAGES = [
    ...OPPORTUNITY_OPEN_STAGES,
    'CLOSED_WON',
    'CLOSED_LOST',
] as const
export type OpportunityStage = (typeof OPPORTUNITY_STAGES)[number]

export type Opportunity = {
    id: string
    customerId: string
    customer: CrmCustomerRef
    leadId: string | null
    lead: {
        id: string
        name: string
        status: LeadStatus
        source?: LeadSource
    } | null
    name: string
    description: string | null
    /** Parsed from the API's 2-decimal string. */
    amount: number | null
    currency: string
    stage: OpportunityStage
    /** When the opportunity entered its current stage (stall clock). */
    stageEnteredAt: string
    probability: number | null
    expectedCloseDate: string | null
    closedAt: string | null
    /** Set when CLOSED_LOST; cleared when the opportunity is reopened. */
    lostReason: string | null
    lostNotes: string | null
    assignedTo: string | null
    /** Set once by the Closed Won handoff; CRM never overwrites or clears it. */
    sdSalesOrderId: string | null
    /** Present on opportunity list/detail payloads; absent on Customer 360 rows. */
    nextActivityStatus?: NextActivityStatus
    nextActivityDueAt?: string | null
    /** Detail/update payloads only: display fields for `assignedTo`. */
    owner?: CrmUserRef | null
    createdAt: string
    updatedAt: string
}

export type CrmUserRef = {
    id: string
    userName: string
    firstName: string
    lastName: string
}

/** One lifecycle audit row (lead / ticket SYSTEM trail). */
export type AuditEntry = {
    id: string
    at: string
    summary: string
    metadata: Record<string, unknown> | null
    actor: CrmUserRef | null
}

export type AttachmentParent = { kind: 'ticket' | 'opportunity' | 'registration'; id: string }

export const RESELLER_REGISTRATION_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const
export type ResellerRegistrationStatus = (typeof RESELLER_REGISTRATION_STATUSES)[number]

export const RESELLER_REFERRAL_SOURCES = [
    'REFERRED_BY_RESELLER',
    'SOCIAL_MEDIA',
    'TIKTOK_AD',
    'OTHER',
] as const
export type ResellerReferralSource = (typeof RESELLER_REFERRAL_SOURCES)[number]

export const RESELLER_PAYMENT_METHODS = ['CASH', 'GCASH', 'BANK_TRANSFER', 'OTHER'] as const
export type ResellerPaymentMethod = (typeof RESELLER_PAYMENT_METHODS)[number]

export type ResellerCompany = { id: string; code: string; name: string }

export type ResellerTier = {
    id: string
    companyId: string
    code: string
    name: string
    packageAmount: string
    discountPct: string
    rebatePct: string
    isActive: boolean
    effectiveFrom: string
    packageProductId: string | null
    upgradeProductId: string | null
    packageProduct?: ResellerTierProduct | null
    upgradeProduct?: ResellerTierProduct | null
}

export type ResellerTierProduct = { id: string; sku: string; name: string; status: string }

export const RESELLER_MEMBERSHIP_MODES = ['VOLUME_RENEWAL', 'FIXED_TERM', 'LIFETIME'] as const
export type ResellerMembershipMode = (typeof RESELLER_MEMBERSHIP_MODES)[number]

export type ResellerSettings = {
    id: string
    companyId: string
    enabled: boolean
    rebateBase: 'NET_PRODUCT' | 'INVOICE_TOTAL'
    packageEarnsRebate: boolean
    rebateHoldDays: number
    rebateMaxMonths: number | null
    rebateMaxOrders: number | null
    membershipMode: ResellerMembershipMode
    membershipTermMonths: number
    renewalMinPurchase: string
    renewalGraceDays: number
}

export type ResellerMembership = {
    mode: ResellerMembershipMode
    termStartedAt: string
    termEndsAt: string | null
    graceEndsAt: string | null
    minimumPurchase: string
    purchased: string
    remaining: string
}

export type ResellerSalesOrderRef = {
    id: string
    orderNumber: string
    status: string
    paymentStatus: string | null
}

export type ResellerPackageOrderOutcome = {
    salesOrderId: string | null
    orderNumber: string | null
    created: boolean
    problem: string | null
    fulfillmentWarning: string | null
}

export type ResellerUpgradeStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'

export type ResellerUpgrade = {
    id: string
    profileId: string
    fromTier: { id: string; code: string; name: string }
    toTier: { id: string; code: string; name: string }
    paidPackageAmount: string
    toPackageAmount: string
    amount: string
    shippingFee: string
    paymentMethod: ResellerPaymentMethod
    paymentReference: string | null
    status: ResellerUpgradeStatus
    paymentVerified: boolean
    verifiedBy: string | null
    verifiedAt: string | null
    approvedBy: string | null
    approvedAt: string | null
    rejectedReason: string | null
    salesOrder: ResellerSalesOrderRef | null
    createdBy: string | null
    createdAt: string
}

export type ResellerUpgradeInput = {
    toTierId: string
    paymentMethod: ResellerPaymentMethod
    paymentReference?: string | null
    shippingFee: string
}

export type ResellerRebate = {
    id: string
    salesOrderId: string
    orderNumber: string | null
    buyerCustomerId: string
    rebatePct: string
    baseKind: string
    baseAmount: string
    amount: string
    reversedAmount: string
    openAmount: string
    status: string
    currency: string
    purchasedAt: string
    earnedAt: string
    payableAt: string
    approvedAt: string | null
    /** Shipped order not delivered yet; the hold has not started. */
    awaitingDelivery: boolean
}

export type ResellerStatus = 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'TERMINATED'

export type ResellerLookup = { id: string; resellerCode: string; name: string }

export type ResellerRegistration = {
    id: string
    companyId: string
    leadId: string | null
    customerId: string | null
    customer: {
        id: string
        customerNumber: string
        companyName: string
        contactName: string
    } | null
    fullName: string
    nickname: string
    businessName: string
    mobile: string
    email: string | null
    fbAccount: string
    messagingHandle: string
    cityProvince: string
    address: string
    tierId: string
    tier: { id: string; code: string; name: string }
    packageAmount: string
    discountPct: string
    rebatePct: string
    recruiterProfileId: string | null
    recruiterProfile: {
        id: string
        resellerCode: string
        customer: { companyName: string; contactName: string }
    } | null
    referralSource: ResellerReferralSource
    referralSourceOther: string | null
    paymentMethod: ResellerPaymentMethod
    paymentReference: string | null
    paymentAmount: string
    verifiedBy: string | null
    verifiedAt: string | null
    paymentVerified: boolean
    preferredCourier: string
    deliveryAddress: string
    shippingFee: string
    confirmedDetails: boolean
    acceptedTerms: boolean
    signedAt: string
    status: ResellerRegistrationStatus
    approvedBy: string | null
    approvedAt: string | null
    rejectedReason: string | null
    createdAt: string
    updatedAt: string
    profile: {
        id: string
        resellerCode: string
        status: ResellerStatus
        customerId: string
        activatedAt: string
        statusReason: string | null
        statusChangedBy: string | null
        statusChangedAt: string | null
        termStartedAt: string | null
        termEndsAt: string | null
        tier: { id: string; code: string; name: string; packageAmount: string }
    } | null
    packageSalesOrderId: string | null
    packageSalesOrder: ResellerSalesOrderRef | null
    warnings?: string[]
    membership?: ResellerMembership | null
}

export type ResellerRegistrationInput = {
    companyId?: string
    customerId?: string | null
    fullName: string
    nickname: string
    businessName: string
    mobile: string
    email?: string | null
    fbAccount: string
    messagingHandle: string
    cityProvince: string
    address: string
    tierId: string
    recruiterCode?: string | null
    referralSource: ResellerReferralSource
    referralSourceOther?: string | null
    paymentMethod: ResellerPaymentMethod
    paymentReference?: string | null
    preferredCourier: string
    deliveryAddress: string
    shippingFee: string
    confirmedDetails: true
    acceptedTerms: true
    leadId?: string
}

export type ResellerListParams = PageParams & {
    companyId: string
    status?: ResellerRegistrationStatus
    search?: string
    paymentUnverified?: boolean
}

export type CustomerReferral = {
    id: string
    companyId: string
    customerId: string
    recruiterProfileId: string
    source: string
    capturedBy: string
    capturedAt: string
    recruiterProfile?: {
        id: string
        resellerCode: string
        status: string
        customer: { companyName: string; contactName: string; customerNumber: string }
    }
} | null

export type CrmAttachment = {
    id: string
    ticketId: string | null
    opportunityId: string | null
    fileName: string
    /** Re-uploading a file name adds the next version. */
    version: number
    mimeType: string | null
    fileSize: number
    uploadedBy: string | null
    uploader: CrmUserRef | null
    createdAt: string
}

/** Read-only view of the SD order linked to an opportunity (SD owns the document). */
export type LinkedSalesOrder = {
    id: string
    orderNumber: string
    status: string
    /** STANDARD | POS | ECOMMERCE */
    channel: string
    /** POS | WEBSITE | CRM | ERP */
    source: string
    currency: string
    /** 2-decimal string from SD. */
    totalAmount: string | null
    lineCount: number
    createdAt: string
    /** Document company when present (SD-owned). */
    companyId?: string | null
    company?: {
        id: string
        code?: string | null
        name: string
        logoUrl?: string | null
    } | null
    companyName?: string | null
    /** POS register branch when the order has one. Ecommerce leaves this empty. */
    branchId?: string | null
    branch?: { id: string; code?: string | null; name: string } | null
    branchName?: string | null
    /** GET :id/sales-order only: read-only O2C status from SD (CRM never writes these). */
    signals?: SalesOrderSignals
}

export type SalesOrderSignals = {
    payment: { method: string | null; status: string | null }
    delivery: {
        shippedAt: string | null
        deliveredAt: string | null
        proofOfDelivery: boolean
        courierName: string | null
        trackingNumber: string | null
    }
    /** Null until SD creates the invoice (at dispatch). */
    invoice: {
        id: string
        invoiceNumber: string
        /** DRAFT | UNPAID | OVERDUE | PAID | CANCELLED | REFUNDED */
        billingStatus: string
        issuedAt: string | null
        paidAt: string | null
        dueDate: string | null
        currency: string
        totalAmount: string
    } | null
    /** No credit check runs in SD or FICO yet. */
    credit: { status: 'NOT_CHECKED' }
}

export {
    QUOTATION_STATUSES,
    REVISION_REASONS,
    type ProductLineInput,
    type Quotation,
    type QuotationLine,
    type QuotationLineIssue,
    type QuotationLinesInput,
    type QuotationPriceChange,
    type QuotationStatus,
    type RevisionReason,
} from '@/modules/sd/services/quotationService'

/**
 * POST /crm/opportunities/:id/win — the order comes from `quotationId` (SENT / ACCEPTED SD
 * quotation) or, without an active quotation, from `lines`; never both. Neither is needed when an
 * SD order is already linked.
 */
export type WinOpportunityInput = {
    lines?: ProductLineInput[]
    quotationId?: string
    notes?: string
}

/** Retry ERP handoff: same sources as win. */
export type CreateOpportunitySalesOrderInput = WinOpportunityInput

export type CreateOpportunitySalesOrderResult = {
    opportunity: Opportunity
    salesOrder: LinkedSalesOrder
    created: boolean
}

export const ACTIVITY_TYPES = ['CALL', 'EMAIL', 'MEETING', 'TODO'] as const
export type ActivityType = (typeof ACTIVITY_TYPES)[number]

/** Server-computed; priority OVERDUE > DUE_TODAY > UPCOMING > NONE. */
export type NextActivityStatus = 'OVERDUE' | 'DUE_TODAY' | 'UPCOMING' | 'NONE'

export type Activity = {
    id: string
    opportunityId: string | null
    leadId: string | null
    ticketId: string | null
    type: ActivityType
    summary: string
    dueAt: string
    assignedTo: string
    assignee: CrmUserRef | null
    doneAt: string | null
    dueStatus: Exclude<NextActivityStatus, 'NONE'> | 'DONE'
    createdAt: string
    updatedAt: string
}

export type CreateActivityInput = {
    type: ActivityType
    summary: string
    /** ISO instant. */
    dueAt: string
    assignedTo?: string
}

export type CompleteActivityInput = {
    next?: CreateActivityInput
}

export type ActivityParent = { kind: 'opportunity' | 'ticket' | 'lead'; id: string }

/** `GET /crm/activities` — calendar feed (due dates on Asia/Manila calendar days). */
export type CrmCalendarActivity = {
    id: string
    type: ActivityType
    summary: string
    dueAt: string
    /** YYYY-MM-DD in Asia/Manila. */
    dueDay: string
    dueStatus: Exclude<NextActivityStatus, 'NONE'> | 'DONE'
    doneAt: string | null
    assignedTo: string
    assignee: CrmUserRef | null
    parent: {
        kind: 'opportunity' | 'ticket' | 'lead'
        id: string
        label: string
    } | null
}

export type CrmActivityCalendar = {
    generatedAt: string
    timeZone: string
    scope: 'mine' | 'all'
    assignedTo: string | null
    from: string
    to: string
    includeDone: boolean
    truncated: boolean
    items: CrmCalendarActivity[]
}

/**
 * Chatter feed entry (Odoo-style): CRM notes / SYSTEM audit rows plus activities, SD quotes
 * and the sales-order link that CRM merges at read time (SD data is never copied here).
 */
export const FEED_ITEM_TYPES = [
    'NOTE',
    'SYSTEM',
    'ACTIVITY',
    'QUOTATION',
    'SALES_ORDER',
] as const
export type FeedItemType = (typeof FEED_ITEM_TYPES)[number]

export type CrmFeedItem = {
    id: string
    type: FeedItemType
    /** ISO instant used for the cursor. */
    at: string
    actor: CrmUserRef | null
    summary: string
    metadata: Record<string, unknown> | null
}

export type OpportunityFeedPage = {
    data: CrmFeedItem[]
    /** Pass this back as `cursor` to page older entries; null = end of the feed. */
    nextCursor: string | null
}

/** A CRM-owned chat note (NOTE rows). SYSTEM rows never reach the client as editable notes. */
export type CrmMessage = {
    id: string
    opportunityId: string | null
    leadId: string | null
    kind: 'NOTE' | 'SYSTEM'
    body: string | null
    metadata: Record<string, unknown> | null
    authorId: string | null
    author: CrmUserRef | null
    createdAt: string
    updatedAt: string | null
    deletedAt: string | null
}

export type OpportunityListParams = PageParams & {
    search?: string
    stage?: OpportunityStage
    customerId?: string
    activity?: ActivityFilter
    lostReason?: string
    /** ISO instant; closed at or after. */
    closedFrom?: string
}

export type CreateOpportunityInput = {
    customerId: string
    name: string
    description?: string
    amount?: number
    currency?: string
    stage?: (typeof OPPORTUNITY_OPEN_STAGES)[number]
    probability?: number
    expectedCloseDate?: string
    leadId?: string
    /** Owner (mandatory). */
    assignedTo: string
}

export type UpdateOpportunityInput = {
    /** Reassigns the owner; it cannot be cleared. */
    assignedTo?: string
    name?: string
    description?: string | null
    amount?: number | null
    currency?: string
    stage?: OpportunityStage
    probability?: number | null
    expectedCloseDate?: string | null
    lostReason?: string | null
    lostNotes?: string | null
}

export type ConvertLeadResult = {
    lead: Lead
    opportunity: Opportunity
    customer: { id: string; created: boolean }
    activitiesMoved: number
}

/** Server-owned stage rules (GET /crm/opportunities/stages). */
export type OpportunityStageMeta = {
    stage: OpportunityStage
    order: number | null
    defaultProbability: number
    isWon: boolean
    isLost: boolean
    requiresCustomer: boolean
    requiresAmount: boolean
    requiresExpectedClose: boolean
}

export type OpportunityStagesConfig = {
    stages: OpportunityStageMeta[]
    lostReasons: string[]
    lostReasonsRequiringNotes: string[]
}

export type PipelineCurrencyTotal = {
    currency: string
    count: number
    /** 2-decimal strings from the API. */
    amount: string
    weightedAmount: string
}

export type OpportunityPipeline = {
    stages: {
        stage: OpportunityStage
        count: number
        byCurrency: PipelineCurrencyTotal[]
    }[]
    totals: PipelineCurrencyTotal[]
}

export type OpportunityPipelineParams = {
    search?: string
    customerId?: string
    assignedTo?: string
}

export const TICKET_STATUSES = [
    'OPEN',
    'IN_PROGRESS',
    'WAITING_CUSTOMER',
    'RESOLVED',
    'CLOSED',
    'CANCELLED',
] as const
export type TicketStatus = (typeof TICKET_STATUSES)[number]

export const TICKET_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const
export type TicketPriority = (typeof TICKET_PRIORITIES)[number]

export const TICKET_CATEGORIES = [
    'GENERAL',
    'PRODUCT',
    'DELIVERY',
    'BILLING',
    'RETURN',
    'COMPLAINT',
    'TECHNICAL',
    'OTHER',
] as const
export type TicketCategory = (typeof TICKET_CATEGORIES)[number]

export type Ticket = {
    id: string
    customerId: string
    customer: CrmCustomerRef
    subject: string
    description: string | null
    status: TicketStatus
    priority: TicketPriority
    category: TicketCategory
    assignedTo: string | null
    /** Free-text reference to an SD/MM return; CRM does not execute RMAs. */
    rmaReference: string | null
    /** SD customer return this ticket handles (storefront returns open one case each). */
    sdReturnRequestId?: string | null
    salesOrderId?: string | null
    returnRequestNumber?: string | null
    createdAt: string
    updatedAt: string
    _count: { comments: number }
    /** Present on ticket list payloads; absent on Customer 360 rows. */
    nextActivityStatus?: NextActivityStatus
    nextActivityDueAt?: string | null
}

/** Read-only view of the SD customer return behind a ticket (SD owns the return). */
export type TicketReturnCase = {
    id: string
    requestNumber: string
    /** REQUESTED | AWAITING_RETURN | RECEIVED | UNDER_INSPECTION | RESTOCKED | … | CLOSED */
    status: string
    /** REPLACEMENT | REFUND | STORE_CREDIT */
    preferredResolution: string | null
    /** NONE | PENDING_REFUND | APPROVED | PAID | FAILED | NOT_REQUIRED */
    refundStatus: string
    reason: string | null
    conditionNote: string | null
    createdAt: string
    approvedAt: string | null
    rejectedAt: string | null
    rejectReason: string | null
    salesOrder: { id: string; orderNumber: string; status: string | null }
    lines: {
        id: string
        sku: string | null
        name: string | null
        quantity: string
        reason: string | null
        disposition: string | null
    }[]
    mmCustomerReturn: { id: string; returnNumber: string; status: string } | null
    replacementOrder: { id: string; orderNumber: string; status: string | null } | null
    /** Latest SD refund record (finance pays it); null until SD records one. */
    refund: {
        refundNumber: string
        /** PENDING_REFUND | APPROVED | PAID | FAILED */
        status: string
        amount: string
        currency: string
        refundMethod: string | null
        isDemo: boolean
        approvedAt: string | null
        paidAt: string | null
        failReason: string | null
        creditMemo: { creditMemoNumber: string; amount: string; status: string } | null
    } | null
    /** Physical + financial resolution (RMA close gate); computed by the server. */
    settlement: { settled: true; blocker: null } | { settled: false; blocker: string }
}

/** Statuses that end a return case; the server allows them only once the return is settled. */
export const TICKET_OVERRIDE_STATUSES = ['RESOLVED', 'CLOSED', 'CANCELLED'] as const
export type TicketOverrideStatus = (typeof TICKET_OVERRIDE_STATUSES)[number]

/** Ticket statuses where activities may still be scheduled (CLOSED / CANCELLED are read-only). */
export const TICKET_ACTIVITY_STATUSES: readonly TicketStatus[] = [
    'OPEN',
    'IN_PROGRESS',
    'WAITING_CUSTOMER',
    'RESOLVED',
]

export type TicketQueue = 'DEFAULT' | 'ALL'
export type TicketSort = 'priority' | 'newest'

export type TicketListParams = PageParams & {
    search?: string
    /** Overrides `queue`. */
    status?: TicketStatus
    /** Server default (DEFAULT) = OPEN + WAITING_CUSTOMER. */
    queue?: TicketQueue
    /** Server default = priority (URGENT → LOW, oldest first). */
    sort?: TicketSort
    priority?: TicketPriority
    customerId?: string
    activity?: ActivityFilter
    /** RETURN = only tickets handling an SD customer return. */
    link?: 'RETURN'
}

export type CreateTicketInput = {
    customerId: string
    subject: string
    description?: string
    priority?: TicketPriority
    category?: TicketCategory
    rmaReference?: string
}

export type UpdateTicketInput = {
    subject?: string
    description?: string | null
    status?: TicketStatus
    priority?: TicketPriority
    category?: TicketCategory
    rmaReference?: string | null
}

export type TicketComment = {
    id: string
    ticketId: string
    body: string
    authorId: string | null
    author: {
        id: string
        userName: string
        firstName: string
        lastName: string
    } | null
    createdAt: string
}

export type LoyaltyTransaction = {
    id: string
    type: 'EARN' | 'REDEEM' | 'EXPIRE' | 'ADJUSTMENT' | 'REVERSAL'
    points: number
    referenceType: string | null
    referenceId: string | null
    note: string | null
    createdAt: string
}

export type LoyaltySummary = {
    /** null when the customer has no loyalty account yet. */
    accountId: string | null
    customerId: string
    pointsBalance: number
    tier: string | null
    transactions: LoyaltyTransaction[]
    /** LOYALTY_MOCK_ACCRUAL is on (demo / staging): mock earn is available. */
    mockAccrual: boolean
}

/** Demo / staging earn: a sales order (once per order) or an explicit grant. */
export type MockEarnInput = { salesOrderId?: string; points?: number; note?: string }

export type MockEarnResult = {
    /** False when this sales order had already earned (nothing changed). */
    created: boolean
    transaction: LoyaltyTransaction
    summary: LoyaltySummary
}

export type CrmProfile = {
    id: string
    customerId: string
    tier: string
    churnScore: number
    notes: string | null
    ownerUserId: string | null
    ratingStars?: number | null
    ratedAt?: string | null
    ratedBy?: string | null
}

/** Current CRM relationship rating snapshot (1–5). */
export type CustomerRating = {
    stars: number
    ratedAt: string | null
    ratedBy: string | null
}

/** Append-only rating history row from CRM. */
export type CustomerRatingEvent = {
    id: string
    customerId: string
    stars: number
    comment: string | null
    previousStars: number | null
    ratedBy: string
    ratedAt: string
}

export type RateCustomerInput = {
    stars: number
    comment?: string
}

export type Customer360 = {
    customer: CrmCustomerRef & {
        email: string
        phone: string
        currency: string
        /** ISO date (YYYY-MM-DD) or null when unset. */
        birthDate: string | null
        createdAt: string
    }
    profile: CrmProfile | null
    /** Current relationship rating; null when never rated. */
    rating: CustomerRating | null
    /** Newest-first rating history (empty when none / unavailable). */
    ratingHistory: CustomerRatingEvent[]
    /** A count is null when its section is unavailable. */
    summary: {
        openOpportunities: number | null
        wonOpportunities: number | null
        openTickets: number | null
        /** All SD orders of this Customer Master (own id + linked shop account); null when unavailable. */
        salesOrders: number | null
    }
    /** Same-email shop accounts not linked to this Customer Master: their orders are not included. */
    unlinkedShopAccounts: { id: string; email: string }[]
    /** Companies that appear on this customer's orders (not limited to the current page). */
    orderCompanies: Customer360OrderCompany[]
    /** Orders with no companyId. Badge label is Unassigned. */
    unassignedOrderCount: number
    /** Orders matching the current company filter (equals salesOrders when unfiltered). */
    orderMatchCount: number
    opportunities: Opportunity[]
    tickets: Ticket[]
    /** null when the loyalty section is unavailable. */
    loyalty: LoyaltySummary | null
    /** Live SD read (most recent 20). */
    orders: Customer360Order[]
    /** Live SCM read for the orders above. */
    shipments: Customer360Shipment[]
    /** Placeholder until FICO exposes a customer invoice query. */
    invoices: unknown[]
    sections: Record<Customer360Section, Customer360SectionState>
}

export type Customer360Section =
    | 'profile'
    | 'opportunities'
    | 'tickets'
    | 'loyalty'
    | 'orders'
    | 'shipments'
    | 'invoices'
    | 'ratings'

/** `unavailable` = the owning module failed this time; `not_connected` = no live source yet. */
export type Customer360SectionState =
    | { status: 'ok' }
    | { status: 'unavailable' | 'not_connected'; message: string }

export type Customer360OrderCompany = {
    id: string
    code: string | null
    name: string
    logoUrl?: string | null
    orderCount: number
}

export type Customer360Order = LinkedSalesOrder & {
    /** CRM opportunity that handed this order to SD, if any. */
    opportunity: { id: string; name: string } | null
}

export type Customer360Shipment = {
    id: string
    reference: string
    status: string
    salesOrderId: string | null
    requestedDeliveryAt: string | null
    latestDeliveryAt: string | null
    deliveredAt: string | null
    hasProofOfDelivery: boolean
    exceptionCode: string | null
    exceptionNote: string | null
    trackingNumber: string | null
    carrier: string | null
    createdAt: string
    updatedAt: string
}

export const DASHBOARD_PERIODS = [30, 90, 365] as const
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number]

/** `GET /crm/dashboard` — every count matches a list filter so widgets can deep-link. */
export type CrmDashboard = {
    generatedAt: string
    periodDays: number
    periodFrom: string
    leads: { new: number; qualified: number }
    overdue: Record<
        'opportunities' | 'tickets',
        { records: number; activities: number }
    >
    pipeline: OpportunityPipeline
    tickets: {
        queueTotal: number
        byStatus: { OPEN: number; WAITING_CUSTOMER: number }
        byPriority: { priority: TicketPriority; count: number }[]
    }
    winLoss: {
        won: {
            count: number
            byCurrency: { currency: string; count: number; amount: string }[]
        }
        lost: { count: number; byReason: { reason: string; count: number }[] }
        winRate: number | null
    }
    conversion: {
        leadsCreated: number
        byStatus: Record<LeadStatus, number>
        converted: number
        disqualified: number
        inProgress: number
        conversionRate: number | null
    }
}

/** `GET /crm/dashboard/cadence` — personal “what to do today”. */
export type CrmCadenceActivity = {
    id: string
    type: string
    summary: string
    dueAt: string
    assignedTo: string
    parent: {
        kind: 'opportunity' | 'ticket' | 'lead'
        id: string
        label: string
    } | null
}

export type CrmCadence = {
    generatedAt: string
    scope: 'mine' | 'all'
    assignedTo: string | null
    overdueActivities: { count: number; items: CrmCadenceActivity[] }
    dueTodayActivities: { count: number; items: CrmCadenceActivity[] }
    openOpportunities: {
        count: number
        items: {
            id: string
            name: string
            stage: string
            amount: string | null
            currency: string
            expectedCloseDate: string | null
        }[]
    }
    openTickets: {
        count: number
        items: {
            id: string
            subject: string
            priority: string
            status: string
        }[]
    }
}

/** `GET /crm/dashboard/lead-sources` — source mix for leads created in a period. */
export type CrmLeadSources = {
    generatedAt: string
    scope: 'mine' | 'all'
    assignedTo: string | null
    periodFrom: string
    periodTo: string
    sources: {
        source: LeadSource
        leadsCreated: number
        converted: number
        conversionRate: number | null
        won: {
            count: number
            byCurrency: { currency: string; count: number; amount: string }[]
        }
    }[]
    totals: {
        leadsCreated: number
        converted: number
        conversionRate: number | null
        wonCount: number
    }
}

/** `GET /crm/dashboard/stalled` — open opps past stage-age threshold. */
export type CrmStalled = {
    generatedAt: string
    scope: 'mine' | 'all'
    assignedTo: string | null
    thresholdDays: number
    count: number
    items: {
        id: string
        name: string
        stage: string
        amount: string | null
        currency: string
        expectedCloseDate: string | null
        stageEnteredAt: string
        daysInStage: number
        assignedTo: string | null
    }[]
}

export const STALL_DEFAULT_THRESHOLD_DAYS = 14

/** `GET /crm/dashboard/pipeline` — open funnel + period win rate. */
export type CrmPipelineMetrics = {
    generatedAt: string
    scope: 'mine' | 'all'
    assignedTo: string | null
    periodFrom: string
    periodTo: string
    stages: {
        stage: string
        count: number
        byCurrency: { currency: string; count: number; totalAmount: string }[]
    }[]
    totals: { currency: string; count: number; totalAmount: string }[]
    winRate: number | null
    won: number
    lost: number
}
