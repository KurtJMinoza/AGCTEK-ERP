import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import type { AuthRequestUser } from '../auth/auth.decorator'
import type { MmAccountingDispatchPayload } from '../mm/common/mm-accounting-event.types'
import { PrismaService } from '../prisma/prisma.service'
import { dueDateFor } from '../sd/sales-invoice-billing'
import {
    CreateFicoArAdjustmentDto,
    CreateFicoArClearingDto,
    CreateFicoArCollectionDto,
    FicoArAdjustmentReasonQueryDto,
    FicoArClearingQueryDto,
    FicoArDashboardQueryDto,
    FicoArDocumentQueryDto,
    FicoArOpenItemQueryDto,
    FicoArPaymentQueryDto,
    ReverseFicoArDocumentDto,
} from './dto/fico-accounts-receivable.dto'
import { ReverseJournalEntryDto } from './dto/fico.dto'
import {
    listArAdjustmentReasons,
    resolveArAdjustmentReason,
    type ArAdjustmentDocumentType,
} from './fico-ar-adjustment.policy'
import { FicoAccountResolutionService } from './fico-account-resolution.service'
import { FicoArDocumentAttachmentService } from './fico-ar-document-attachment.service'
import { FicoArPaymentAttachmentService } from './fico-ar-payment-attachment.service'
import { FicoCompanyAccessService } from './fico-company-access.service'
import { FicoJournalService } from './fico-journal.service'
import { FicoPostingValidationService } from './fico-posting-validation.service'
import { FicoSdPostingService } from './fico-sd-posting.service'
import { FICO_TREASURY_PAYMENT_METHOD_HINTS } from './fico-treasury-payment-determination.policy'
import { FicoTreasuryPaymentResolutionService } from './fico-treasury-payment-resolution.service'
import {
    companyDefaultForSdRole,
    loadCompanyGlDefaults,
} from './fico-company-gl-defaults'
import type { FinancialPostingLineInput } from './fico-financial-posting.types'

type Actor = AuthRequestUser | undefined
const MONEY_TOLERANCE = new Decimal('0.01')
const OPEN_STATUSES = ['OPEN', 'PARTIALLY_CLEARED'] as const

type ArPostingResult = {
    created: boolean
    duplicate: boolean
    skipped?: boolean
    skipReason?: string
    journalEntryId?: string
}

/** Local AR delegates for typed transaction clients. */
type ArDocumentDelegate = {
    findUnique: (args: unknown) => Promise<any>
    findFirst: (args: unknown) => Promise<any>
    findMany: (args: unknown) => Promise<any[]>
    create: (args: unknown) => Promise<any>
    update: (args: unknown) => Promise<any>
}

type ArOpenItemDelegate = {
    findMany: (args: unknown) => Promise<any[]>
    create: (args: unknown) => Promise<any>
    update: (args: unknown) => Promise<any>
}

type ArTx = Prisma.TransactionClient & {
    ficoArDocument: ArDocumentDelegate
    ficoArOpenItem: ArOpenItemDelegate
}

function day(value: Date | string) {
    const date = typeof value === 'string' ? new Date(value) : new Date(value)
    if (Number.isNaN(date.getTime())) {
        throw new BadRequestException('A valid posting date is required.')
    }
    return new Date(
        Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    )
}

function money(value: Decimal | Prisma.Decimal | number | string | null | undefined) {
    return new Decimal(value?.toString?.() ?? value ?? 0)
}

type JournalResult = {
    created: boolean
    duplicate: boolean
    journalEntryId?: string
    documentNumber?: string
}

type MarketplaceSettlementCollectionInput = {
    companyId: string
    customerId: string
    settlementId: string
    paymentDate: Date
    postingDate: Date
    currencyCode: string
    totalAmount: Decimal | number | string
    cashAmount?: Decimal | number | string
    treasuryAccountId?: string | null
    paymentReference?: string | null
    remarks?: string | null
    idempotencyKey: string
    allocations: Array<{ openItemId: string; amount: Decimal | number | string }>
    lines: FinancialPostingLineInput[]
    userId?: string | null
    metadata?: Record<string, unknown>
    attachment?: {
        fileName: string
        contentBase64: string
        documentType?: string
        mimeType?: string
    }
    afterPersist?: (
        tx: Prisma.TransactionClient,
        journal: { id: string; documentNumber: string | null; postedAt: Date | null },
        payment: { id: string },
    ) => Promise<void>
}

@Injectable()
export class FicoAccountsReceivableService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
        private readonly accountResolution: FicoAccountResolutionService,
        private readonly postingValidation: FicoPostingValidationService,
        private readonly journal: FicoJournalService,
        private readonly sdPosting: FicoSdPostingService,
        private readonly treasuryPayment: FicoTreasuryPaymentResolutionService,
        private readonly paymentAttachments: FicoArPaymentAttachmentService,
        private readonly documentAttachments: FicoArDocumentAttachmentService,
    ) {}

    supportsAccountingPayload(payload: MmAccountingDispatchPayload) {
        if (
            payload.eventType === 'SalesInvoiceIssued' ||
            payload.eventType === 'SalesInvoicePaid'
        ) {
            return true
        }
        return (
            this.sdPosting.isSdAccountingPayload(payload) &&
            [
                'PosSaleCompleted',
                'PosCollectionCompleted',
                'SdSalesInvoicePosted',
                'SdCustomerCollection',
                'PosSaleRefunded',
                'PosCustomerDepositCompleted',
                'SdSalesReturnCreditMemo',
            ].includes(payload.eventType)
        )
    }

    async handleAccountingPayload(
        payload: MmAccountingDispatchPayload,
    ): Promise<ArPostingResult> {
        if (payload.eventType === 'SalesInvoiceIssued') {
            return this.postIssuedSalesInvoice(payload)
        }
        if (payload.eventType === 'SalesInvoicePaid') {
            return this.clearPaidSalesInvoice(payload)
        }
        const result = await this.postFromAccountingEvent(payload)
        return {
            created: result.created,
            duplicate: result.duplicate,
            journalEntryId: result.journalEntryId,
        }
    }

    async postIssuedSalesInvoice(
        payload: MmAccountingDispatchPayload,
    ): Promise<ArPostingResult> {
        if (payload.eventType !== 'SalesInvoiceIssued') {
            throw new BadRequestException(
                `Unsupported AR accounting event ${payload.eventType}.`,
            )
        }

        const invoice = await this.prisma.sdSalesInvoice.findUnique({
            where: { id: payload.documentId },
            include: {
                salesOrder: {
                    select: {
                        id: true,
                        orderNumber: true,
                        channel: true,
                        customerId: true,
                        customerName: true,
                        lines: { select: { taxAmount: true } },
                    },
                },
            },
        })
        if (!invoice) {
            throw new NotFoundException('Sales invoice source document not found.')
        }
        if (invoice.companyId !== payload.companyId) {
            throw new BadRequestException(
                'Sales invoice company does not match the accounting event.',
            )
        }
        if (!['ISSUED', 'PAID'].includes(invoice.status)) {
            throw new BadRequestException(
                `Sales invoice status ${invoice.status} cannot be posted to Accounts Receivable.`,
            )
        }

        const skip = await this.shouldSkipPosOwnedOrder(invoice.salesOrder)
        if (skip) {
            return {
                created: false,
                duplicate: false,
                skipped: true,
                skipReason: skip,
            }
        }

        const existing = await this.prisma.ficoArDocument.findUnique({
            where: { sourceSalesInvoiceId: invoice.id },
            select: { id: true, status: true, journalEntryId: true },
        })
        if (existing) {
            if (existing.status === 'REVERSED') {
                throw new BadRequestException(
                    'The AR document for this sales invoice was reversed; create a new invoice to repost.',
                )
            }
            return {
                created: false,
                duplicate: true,
                journalEntryId: existing.journalEntryId,
            }
        }

        const customerId = invoice.salesOrder.customerId
        if (!customerId) {
            throw new BadRequestException(
                'Sales invoice has no customer identity for Accounts Receivable.',
            )
        }
        const customer = await this.prisma.sdCustomer.findUnique({
            where: { id: customerId },
            select: { id: true, customerNumber: true, companyName: true },
        })
        if (!customer) {
            throw new BadRequestException(
                'Customer master not found for Accounts Receivable posting.',
            )
        }

        const issuedAt = invoice.issuedAt ?? new Date(payload.postingDate)
        const postingDate = day(issuedAt)
        const documentDate = postingDate
        const baselineDate = postingDate
        const due = dueDateFor(issuedAt)
        const dueDate = due ? day(due) : this.addDays(baselineDate, 30)
        const currencyCode = (
            invoice.currency ||
            payload.currencyCode ||
            'PHP'
        ).toUpperCase()

        const taxAmount = invoice.salesOrder.lines.reduce(
            (sum, line) => sum.plus(line.taxAmount ?? 0),
            new Decimal(0),
        )
        const grossAmount = money(invoice.totalAmount)
        if (!grossAmount.gt(0)) {
            throw new BadRequestException(
                'Sales invoice total must be greater than zero before AR posting.',
            )
        }
        const netAmount = grossAmount.minus(taxAmount)
        if (netAmount.lt(0)) {
            throw new BadRequestException(
                'Sales invoice tax cannot exceed the invoice total.',
            )
        }

        const settings = await this.loadCompanyAccounts(invoice.companyId)
        const receivableAccountId = await this.resolveRuleAccount(
            invoice.companyId,
            postingDate,
            currencyCode,
            'ACCOUNTS_RECEIVABLE',
            'DEBIT',
            settings.defaultReceivableAccountId,
        )
        const receivableGl = await this.prisma.ficoGlAccount.findUnique({
            where: { id: receivableAccountId },
            select: { id: true, accountCode: true, accountName: true },
        })
        if (!receivableGl) {
            throw new BadRequestException('Receivable G/L account was not found.')
        }

        const lines: Array<{
            glAccountId: string
            debit: Decimal
            credit: Decimal
            description: string
        }> = [
            {
                glAccountId: receivableAccountId,
                debit: grossAmount,
                credit: new Decimal(0),
                description: `Accounts receivable · ${invoice.invoiceNumber}`,
            },
        ]
        if (netAmount.gt(0)) {
            const revenueAccountId = await this.resolveRuleAccount(
                invoice.companyId,
                postingDate,
                currencyCode,
                'SALES_REVENUE',
                'CREDIT',
                settings.defaultSalesRevenueAccountId,
            )
            lines.push({
                glAccountId: revenueAccountId,
                debit: new Decimal(0),
                credit: netAmount,
                description: `Sales revenue · ${invoice.invoiceNumber}`,
            })
        }
        if (taxAmount.gt(0)) {
            const taxAccountId = await this.resolveRuleAccount(
                invoice.companyId,
                postingDate,
                currencyCode,
                'OUTPUT_TAX',
                'CREDIT',
                settings.defaultTaxOutputAccountId,
            )
            lines.push({
                glAccountId: taxAccountId,
                debit: new Decimal(0),
                credit: taxAmount,
                description: `Output tax · ${invoice.invoiceNumber}`,
            })
        }

        const idempotencyKey =
            payload.idempotencyKey ?? `sales-invoice-ar:${invoice.id}`

        const result = await this.journal.postAutomaticJournal({
            companyId: invoice.companyId,
            documentType: 'CUSTOMER_INVOICE',
            documentDate,
            postingDate,
            currencyCode,
            sourceModule: 'AR',
            sourceDocumentType: 'SALES_INVOICE',
            sourceDocumentId: invoice.id,
            sourceEventId: payload.sourceEventId ?? null,
            sourceTransactionId:
                typeof payload.sourceTransactionId === 'string'
                    ? payload.sourceTransactionId
                    : null,
            mmAccountingEventId: payload.mmAccountingEventId ?? null,
            idempotencyKey,
            sourcePostingKey: idempotencyKey,
            description: `Customer invoice ${invoice.invoiceNumber}`,
            reference: invoice.invoiceNumber,
            lines,
            metadata: {
                arDocumentType: 'INVOICE',
                salesInvoiceId: invoice.id,
                salesInvoiceNumber: invoice.invoiceNumber,
                salesOrderId: invoice.salesOrderId,
                customerId,
                reconciliationAccountId: receivableGl.id,
                reconciliationAccountCode: receivableGl.accountCode,
                sourceAccountingEventId: payload.mmAccountingEventId ?? null,
            },
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            subledgerPosting: 'AR',
            afterPersist: async (tx, journalEntry) => {
                const arTx = tx as ArTx
                const document = await arTx.ficoArDocument.create({
                    data: {
                        companyId: invoice.companyId,
                        customerId,
                        sourceSalesInvoiceId: invoice.id,
                        journalEntryId: journalEntry.id,
                        documentType: 'INVOICE',
                        status: 'POSTED',
                        referenceNumber: invoice.invoiceNumber,
                        documentDate,
                        postingDate,
                        baselineDate,
                        dueDate,
                        currencyCode,
                        netAmount,
                        taxAmount,
                        grossAmount,
                        receivableAmount: grossAmount,
                        reconciliationAccountId: receivableGl.id,
                        reconciliationAccountCode: receivableGl.accountCode,
                        createdBy: null,
                    },
                })
                await arTx.ficoArOpenItem.create({
                    data: {
                        companyId: invoice.companyId,
                        customerId,
                        documentId: document.id,
                        reconciliationAccountId: receivableGl.id,
                        itemType: 'INVOICE',
                        direction: 'DEBIT',
                        originalAmount: grossAmount,
                        openAmount: grossAmount,
                        currencyCode,
                        baselineDate,
                        dueDate,
                        status: 'OPEN',
                    },
                })
                await arTx.ficoAccountingAuditLog.create({
                    data: {
                        companyId: invoice.companyId,
                        actorId: null,
                        action: 'AR_INVOICE_POST',
                        entityType: 'FicoArDocument',
                        entityId: document.id,
                        newValues: {
                            salesInvoiceId: invoice.id,
                            invoiceNumber: invoice.invoiceNumber,
                            journalEntryId: journalEntry.id,
                            receivableAmount: grossAmount.toString(),
                            dueDate: dueDate.toISOString().slice(0, 10),
                        },
                    },
                })
            },
        })

        return {
            created: result.created,
            duplicate: result.duplicate,
            journalEntryId: result.journalEntryId,
        }
    }

    async clearPaidSalesInvoice(
        payload: MmAccountingDispatchPayload,
    ): Promise<ArPostingResult> {
        if (payload.eventType !== 'SalesInvoicePaid') {
            throw new BadRequestException(
                `Unsupported AR accounting event ${payload.eventType}.`,
            )
        }

        const invoice = await this.prisma.sdSalesInvoice.findUnique({
            where: { id: payload.documentId },
            include: {
                salesOrder: {
                    select: {
                        id: true,
                        orderNumber: true,
                        channel: true,
                        customerId: true,
                    },
                },
            },
        })
        if (!invoice) {
            throw new NotFoundException('Sales invoice source document not found.')
        }
        if (invoice.companyId !== payload.companyId) {
            throw new BadRequestException(
                'Sales invoice company does not match the accounting event.',
            )
        }

        const skip = await this.shouldSkipPosOwnedOrder(invoice.salesOrder)
        if (skip) {
            return {
                created: false,
                duplicate: false,
                skipped: true,
                skipReason: skip,
            }
        }

        const document = await this.prisma.ficoArDocument.findUnique({
            where: { sourceSalesInvoiceId: invoice.id },
            include: { openItem: true },
        })
        if (!document) {
            // Issue event may still be in flight; fail retryably via validation.
            throw new BadRequestException(
                'Accounts Receivable document not found for paid sales invoice; issue posting must complete first.',
            )
        }
        if (document.status === 'REVERSED') {
            throw new BadRequestException(
                'Cannot clear a reversed Accounts Receivable document.',
            )
        }
        if (document.clearingJournalEntryId) {
            return {
                created: false,
                duplicate: true,
                journalEntryId: document.clearingJournalEntryId,
            }
        }
        const openItem = document.openItem
        if (!openItem) {
            throw new BadRequestException(
                'Accounts Receivable open item missing for paid sales invoice.',
            )
        }
        if (openItem.status === 'CLEARED') {
            return {
                created: false,
                duplicate: true,
                journalEntryId: document.journalEntryId,
            }
        }

        const clearAmount = money(openItem.openAmount)
        if (!clearAmount.gt(0)) {
            await this.prisma.ficoArOpenItem.update({
                where: { id: openItem.id },
                data: { status: 'CLEARED', openAmount: new Decimal(0), clearedAt: new Date() },
            })
            return {
                created: false,
                duplicate: true,
                journalEntryId: document.journalEntryId,
            }
        }

        const payloadPaidAt = (payload as unknown as { paidAt?: string }).paidAt
        const paidAt =
            invoice.paidAt ??
            (typeof payloadPaidAt === 'string'
                ? new Date(payloadPaidAt)
                : new Date(payload.postingDate))
        const postingDate = day(paidAt)
        const currencyCode = document.currencyCode
        const settings = await this.loadCompanyAccounts(invoice.companyId)
        const cashAccountId = await this.resolveRuleAccount(
            invoice.companyId,
            postingDate,
            currencyCode,
            'PAYMENT_CLEARING',
            'DEBIT',
            settings.defaultCashAccountId,
        )
        const arAccountId =
            document.reconciliationAccountId ??
            openItem.reconciliationAccountId ??
            (await this.resolveRuleAccount(
                invoice.companyId,
                postingDate,
                currencyCode,
                'ACCOUNTS_RECEIVABLE',
                'CREDIT',
                settings.defaultReceivableAccountId,
            ))

        const idempotencyKey =
            payload.idempotencyKey ?? `sales-invoice-ar-clear:${invoice.id}`

        const result = await this.journal.postAutomaticJournal({
            companyId: invoice.companyId,
            documentType: 'CUSTOMER_RECEIPT',
            documentDate: postingDate,
            postingDate,
            currencyCode,
            sourceModule: 'AR',
            sourceDocumentType: 'SALES_INVOICE',
            sourceDocumentId: invoice.id,
            sourceEventId: payload.sourceEventId ?? null,
            mmAccountingEventId: payload.mmAccountingEventId ?? null,
            idempotencyKey,
            sourcePostingKey: idempotencyKey,
            description: `Customer receipt · ${invoice.invoiceNumber}`,
            reference: invoice.invoiceNumber,
            lines: [
                {
                    glAccountId: cashAccountId,
                    debit: clearAmount,
                    credit: new Decimal(0),
                    description: `Cash/bank clearing · ${invoice.invoiceNumber}`,
                },
                {
                    glAccountId: arAccountId,
                    debit: new Decimal(0),
                    credit: clearAmount,
                    description: `AR clearing · ${invoice.invoiceNumber}`,
                },
            ],
            metadata: {
                arDocumentType: 'RECEIPT',
                salesInvoiceId: invoice.id,
                arDocumentId: document.id,
                openItemId: openItem.id,
            },
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            subledgerPosting: 'AR',
            afterPersist: async (tx, journalEntry) => {
                const arTx = tx as ArTx
                await arTx.ficoArDocument.update({
                    where: { id: document.id },
                    data: { clearingJournalEntryId: journalEntry.id },
                })
                await arTx.ficoArOpenItem.update({
                    where: { id: openItem.id },
                    data: {
                        openAmount: new Decimal(0),
                        status: 'CLEARED',
                        clearedAt: journalEntry.postedAt ?? new Date(),
                    },
                })
                await arTx.ficoAccountingAuditLog.create({
                    data: {
                        companyId: invoice.companyId,
                        actorId: null,
                        action: 'AR_INVOICE_CLEAR',
                        entityType: 'FicoArDocument',
                        entityId: document.id,
                        newValues: {
                            salesInvoiceId: invoice.id,
                            clearingJournalEntryId: journalEntry.id,
                            clearedAmount: clearAmount.toString(),
                        },
                    },
                })
            },
        })

        return {
            created: result.created,
            duplicate: result.duplicate,
            journalEntryId: result.journalEntryId,
        }
    }

    /** SD accounting dispatch → journal + optional AR subledger (open items). */
    async postFromAccountingEvent(
        payload: MmAccountingDispatchPayload,
    ): Promise<JournalResult> {
        if (payload.eventType === 'PosSaleCompleted') {
            const salePayload = payload as MmAccountingDispatchPayload & {
                outstandingBalance?: string
                advanceAppliedAmount?: string
            }
            const outstanding = money(salePayload.outstandingBalance ?? 0)
            const advanceApplied = money(salePayload.advanceAppliedAmount ?? 0)
            if (!outstanding.gt(0) && !advanceApplied.gt(0)) {
                return this.journal.createFromAccountingEvent(payload)
            }
            return this.postPosSaleWithReceivable(payload)
        }
        if (payload.eventType === 'PosCollectionCompleted') {
            return this.postPosCollection(payload)
        }
        if (payload.eventType === 'SdSalesInvoicePosted') {
            return this.postSdSalesInvoice(payload)
        }
        if (payload.eventType === 'SdCustomerCollection') {
            return this.postSdInvoiceCollection(payload)
        }
        if (payload.eventType === 'PosSaleRefunded') {
            return this.journal.createFromAccountingEvent(payload)
        }
        if (payload.eventType === 'PosCustomerDepositCompleted') {
            return this.postPosCustomerDeposit(payload)
        }
        if (payload.eventType === 'SdSalesReturnCreditMemo') {
            return this.postSalesReturnCreditMemo(payload)
        }
        throw new BadRequestException(`Unsupported AR accounting event ${payload.eventType}.`)
    }

    async listOpenItems(query: FicoArOpenItemQueryDto, user: Actor) {
        await this.access.assertAccess(user, query.companyId)
        const asOfDate = query.asOfDate ? day(query.asOfDate) : day(new Date())
        const where: Record<string, unknown> = {
            companyId: query.companyId,
            ...(query.customerId ? { customerId: query.customerId } : {}),
            ...(query.branchId || query.salesSourceId
                ? {
                      document: {
                          sourceExtPlatformTransaction: {
                              ...(query.branchId ? { branchId: query.branchId } : {}),
                              ...(query.salesSourceId
                                  ? { salesSourceId: query.salesSourceId }
                                  : {}),
                          },
                      },
                  }
                : {}),
            status: query.status ? query.status : { in: [...OPEN_STATUSES] },
            ...(query.status === 'CLEARED' || query.status === 'REVERSED'
                ? {}
                : { openAmount: { gt: MONEY_TOLERANCE } }),
        }
        if (query.overdueOnly) {
            where.dueDate = { lt: asOfDate }
        }
        if (query.search?.trim()) {
            const term = query.search.trim()
            where.OR = [
                {
                    customer: {
                        OR: [
                            { customerNumber: { contains: term, mode: 'insensitive' } },
                            { companyName: { contains: term, mode: 'insensitive' } },
                        ],
                    },
                },
                {
                    document: {
                        OR: [
                            { referenceNumber: { contains: term, mode: 'insensitive' } },
                            {
                                sourceExtPlatformTransaction: {
                                    OR: [
                                        {
                                            externalOrderRef: {
                                                contains: term,
                                                mode: 'insensitive',
                                            },
                                        },
                                        {
                                            salesSource: {
                                                OR: [
                                                    { code: { contains: term, mode: 'insensitive' } },
                                                    { name: { contains: term, mode: 'insensitive' } },
                                                ],
                                            },
                                        },
                                    ],
                                },
                            },
                            {
                                sourceSalesInvoice: {
                                    invoiceNumber: {
                                        contains: term,
                                        mode: 'insensitive',
                                    },
                                },
                            },
                        ],
                    },
                },
            ]
        }

        const items = await this.prisma.ficoArOpenItem.findMany({
            where,
            include: {
                customer: {
                    select: {
                        id: true,
                        customerNumber: true,
                        companyName: true,
                        contactName: true,
                    },
                },
                reconciliationAccount: {
                    select: { id: true, accountCode: true, accountName: true },
                },
                document: {
                    select: {
                        id: true,
                        documentType: true,
                        status: true,
                        referenceNumber: true,
                        documentDate: true,
                        postingDate: true,
                        dueDate: true,
                        journalEntryId: true,
                        clearingJournalEntryId: true,
                        sourceSalesOrderId: true,
                        sourceSalesInvoiceId: true,
                        sourceSalesInvoice: {
                            select: { id: true, invoiceNumber: true },
                        },
                        sourceExtPlatformTransaction: {
                            select: {
                                id: true,
                                transactionNumber: true,
                                externalOrderRef: true,
                                salesSource: { select: { id: true, code: true, name: true } },
                                branch: { select: { id: true, code: true, name: true } },
                            },
                        },
                        journalEntry: {
                            select: { id: true, documentNumber: true },
                        },
                    },
                },
            },
            orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
        })

        return items.map((item) => {
            const outstanding =
                ['OPEN', 'PARTIALLY_CLEARED'].includes(item.status) &&
                money(item.openAmount).gt(MONEY_TOLERANCE)
            const aging = outstanding
                ? this.agingDayMetrics(asOfDate, item.dueDate, item.baselineDate)
                : { overdueDays: 0, daysUntilDue: 0 }
            return {
                ...item,
                originalAmount: money(item.originalAmount).toString(),
                settledAmount: money(item.settledAmount).toString(),
                openAmount: money(item.openAmount).toString(),
                marketplace: item.document.sourceExtPlatformTransaction
                    ? {
                          transactionId: item.document.sourceExtPlatformTransaction.id,
                          transactionNumber:
                              item.document.sourceExtPlatformTransaction.transactionNumber,
                          externalOrderRef:
                              item.document.sourceExtPlatformTransaction.externalOrderRef,
                          platform: item.document.sourceExtPlatformTransaction.salesSource,
                          branch: item.document.sourceExtPlatformTransaction.branch,
                      }
                    : null,
                ...aging,
            }
        })
    }

    /**
     * Read-only balance of customer advances available for automatic POS
     * application. The AR open item remains the authority; SD only uses this
     * value to price the checkout before the sale event is posted.
     */
    async getAvailableCustomerAdvance(
        companyId: string,
        customerId: string,
        currencyCode = 'PHP',
    ): Promise<number> {
        const items = await this.prisma.ficoArOpenItem.findMany({
            where: {
                companyId,
                customerId,
                direction: 'CREDIT',
                itemType: 'ADVANCE',
                currencyCode: currencyCode.trim().toUpperCase(),
                status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
                openAmount: { gt: MONEY_TOLERANCE },
            },
            select: { openAmount: true },
        })
        return Number(
            items
                .reduce(
                    (total, item) => total.plus(money(item.openAmount)),
                    new Decimal(0),
                )
                .toDecimalPlaces(2),
        )
    }

    async listDocuments(query: FicoArDocumentQueryDto, user: Actor) {
        await this.access.assertAccess(user, query.companyId)
        const where: Record<string, unknown> = {
            companyId: query.companyId,
            ...(query.customerId ? { customerId: query.customerId } : {}),
            ...(query.branchId || query.salesSourceId
                ? {
                      sourceExtPlatformTransaction: {
                          ...(query.branchId ? { branchId: query.branchId } : {}),
                          ...(query.salesSourceId
                              ? { salesSourceId: query.salesSourceId }
                              : {}),
                      },
                  }
                : {}),
            ...(query.status ? { status: query.status } : {}),
            ...(query.documentType ? { documentType: query.documentType } : {}),
        }
        if (query.search?.trim()) {
            const term = query.search.trim()
            where.OR = [
                { referenceNumber: { contains: term, mode: 'insensitive' } },
                {
                    sourceSalesInvoice: {
                        invoiceNumber: { contains: term, mode: 'insensitive' },
                    },
                },
                {
                    customer: {
                        OR: [
                            { customerNumber: { contains: term, mode: 'insensitive' } },
                            { companyName: { contains: term, mode: 'insensitive' } },
                        ],
                    },
                },
                {
                    sourceExtPlatformTransaction: {
                        OR: [
                            {
                                externalOrderRef: {
                                    contains: term,
                                    mode: 'insensitive',
                                },
                            },
                            {
                                salesSource: {
                                    OR: [
                                        { code: { contains: term, mode: 'insensitive' } },
                                        { name: { contains: term, mode: 'insensitive' } },
                                    ],
                                },
                            },
                        ],
                    },
                },
            ]
        }
        const rows = await this.prisma.ficoArDocument.findMany({
            where,
            include: {
                customer: {
                    select: {
                        id: true,
                        customerNumber: true,
                        companyName: true,
                        contactName: true,
                    },
                },
                sourceSalesInvoice: {
                    select: { id: true, invoiceNumber: true, status: true },
                },
                sourceExtPlatformTransaction: {
                    select: {
                        id: true,
                        transactionNumber: true,
                        externalOrderRef: true,
                        externalPlatformName: true,
                        salesSource: { select: { id: true, code: true, name: true } },
                        branch: { select: { id: true, code: true, name: true } },
                    },
                },
                journalEntry: {
                    select: { id: true, documentNumber: true, status: true },
                },
                clearingJournalEntry: {
                    select: { id: true, documentNumber: true, status: true },
                },
                reversalJournalEntry: {
                    select: { id: true, documentNumber: true, status: true },
                },
                openItem: {
                    select: {
                        id: true,
                        openAmount: true,
                        originalAmount: true,
                        settledAmount: true,
                        status: true,
                        dueDate: true,
                    },
                },
                _count: {
                    select: {
                        attachments: { where: { deletedAt: null } },
                    },
                },
            },
            orderBy: [{ postingDate: 'desc' }, { createdAt: 'desc' }],
        })
        return rows.map((row) => ({
            ...row,
            netAmount: money(row.netAmount).toString(),
            taxAmount: money(row.taxAmount).toString(),
            grossAmount: money(row.grossAmount).toString(),
            receivableAmount: money(row.receivableAmount).toString(),
            attachmentCount: row._count.attachments,
            openItem: row.openItem
                ? {
                      ...row.openItem,
                      openAmount: money(row.openItem.openAmount).toString(),
                      originalAmount: money(row.openItem.originalAmount).toString(),
                      settledAmount: money(row.openItem.settledAmount).toString(),
                  }
                : null,
            _count: undefined,
        }))
    }

    async getDocument(documentId: string, companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const document = await this.prisma.ficoArDocument.findFirst({
            where: { id: documentId, companyId },
            include: {
                customer: {
                    select: {
                        id: true,
                        customerNumber: true,
                        companyName: true,
                        email: true,
                    },
                },
                reconciliationAccount: {
                    select: { id: true, accountCode: true, accountName: true },
                },
                sourceSalesInvoice: {
                    select: {
                        id: true,
                        invoiceNumber: true,
                        status: true,
                        salesOrderId: true,
                        issuedAt: true,
                        paidAt: true,
                    },
                },
                sourceExtPlatformTransaction: {
                    include: {
                        salesSource: { select: { id: true, code: true, name: true } },
                        branch: { select: { id: true, code: true, name: true } },
                    },
                },
                journalEntry: {
                    include: {
                        lines: {
                            include: {
                                glAccount: {
                                    select: {
                                        id: true,
                                        accountCode: true,
                                        accountName: true,
                                    },
                                },
                            },
                            orderBy: { lineNumber: 'asc' },
                        },
                    },
                },
                clearingJournalEntry: {
                    select: { id: true, documentNumber: true, status: true },
                },
                openItem: true,
            },
        })
        if (!document) throw new NotFoundException('AR document not found.')
        const asOf = day(new Date())
        const aging = document.openItem
            ? this.agingBucket(
                  document.openItem.dueDate ?? document.openItem.baselineDate,
                  asOf,
              )
            : null
        return { ...document, aging }
    }

    async getAging(companyId: string, asOf: string | undefined, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const asOfDate = day(asOf ?? new Date())
        const items = await this.prisma.ficoArOpenItem.findMany({
            where: {
                companyId,
                status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
                openAmount: { gt: MONEY_TOLERANCE },
            },
            include: {
                customer: {
                    select: {
                        id: true,
                        customerNumber: true,
                        companyName: true,
                        contactName: true,
                    },
                },
                document: {
                    select: {
                        id: true,
                        referenceNumber: true,
                        journalEntryId: true,
                        postingDate: true,
                        sourceExtPlatformTransaction: {
                            select: {
                                transactionNumber: true,
                                externalOrderRef: true,
                                salesSource: { select: { code: true, name: true } },
                                branch: { select: { id: true, code: true, name: true } },
                            },
                        },
                    },
                },
            },
            orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
        })
        const buckets = {
            current: new Decimal(0),
            days1To30: new Decimal(0),
            days31To60: new Decimal(0),
            days61To90: new Decimal(0),
            over90: new Decimal(0),
            customerCredits: new Decimal(0),
        }
        const rows = items.map((item) => {
            const amount = money(item.openAmount)
            const anchor = item.dueDate ?? item.baselineDate
            const aging = this.agingDayMetrics(
                asOfDate,
                item.dueDate,
                item.baselineDate,
            )
            const { overdueDays } = aging
            const signedOpenAmount =
                item.direction === 'DEBIT' ? amount : amount.negated()

            if (item.direction === 'CREDIT') {
                buckets.customerCredits = buckets.customerCredits.plus(amount)
            } else if (overdueDays === 0) {
                buckets.current = buckets.current.plus(amount)
            } else if (overdueDays <= 30) {
                buckets.days1To30 = buckets.days1To30.plus(amount)
            } else if (overdueDays <= 60) {
                buckets.days31To60 = buckets.days31To60.plus(amount)
            } else if (overdueDays <= 90) {
                buckets.days61To90 = buckets.days61To90.plus(amount)
            } else {
                buckets.over90 = buckets.over90.plus(amount)
            }

            return {
                ...item,
                settledAmount: money(item.settledAmount),
                ...aging,
                signedOpenAmount,
                dueAnchor: anchor,
                marketplace: item.document.sourceExtPlatformTransaction
                    ? {
                          transactionNumber:
                              item.document.sourceExtPlatformTransaction.transactionNumber,
                          externalOrderRef:
                              item.document.sourceExtPlatformTransaction.externalOrderRef,
                          platform: item.document.sourceExtPlatformTransaction.salesSource,
                          branch: item.document.sourceExtPlatformTransaction.branch,
                      }
                    : null,
            }
        })
        const totalReceivable = rows
            .filter((item) => item.direction === 'DEBIT')
            .reduce((total, item) => total.plus(money(item.openAmount)), new Decimal(0))

        return {
            asOfDate: asOfDate.toISOString().slice(0, 10),
            buckets: {
                current: buckets.current.toString(),
                days1To30: buckets.days1To30.toString(),
                days31To60: buckets.days31To60.toString(),
                days61To90: buckets.days61To90.toString(),
                over90: buckets.over90.toString(),
                customerCredits: buckets.customerCredits.toString(),
            },
            totalReceivable: totalReceivable.toString(),
            items: rows,
        }
    }

    async getDashboard(query: FicoArDashboardQueryDto, user: Actor) {
        await this.access.assertAccess(user, query.companyId)
        const asOfDate = day(query.asOfDate ?? new Date())
        const fromDate = query.fromDate ? day(query.fromDate) : null
        const toDate = query.toDate ? day(query.toDate) : null
        const settings = await this.prisma.ficoCompanyAccountingSettings.findUnique({
            where: { companyId: query.companyId },
            select: { baseCurrency: true },
        })
        const baseCurrency = settings?.baseCurrency ?? 'PHP'

        const [openItems, customerCollections, marketplacePayouts, exceptions, aging] = await Promise.all([
            this.prisma.ficoArOpenItem.findMany({
                where: {
                    companyId: query.companyId,
                    status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
                },
            }),
            fromDate && toDate
                ? this.prisma.ficoArPayment.aggregate({
                      where: {
                          companyId: query.companyId,
                          status: 'POSTED',
                          OR: [
                              { paymentMethodCode: null },
                              { paymentMethodCode: { not: 'MARKETPLACE_SETTLEMENT' } },
                          ],
                          paymentDate: { gte: fromDate, lte: toDate },
                      },
                      _sum: { cashAmount: true },
                      _count: true,
                  })
                : Promise.resolve({ _sum: { cashAmount: null }, _count: 0 }),
            fromDate && toDate
                ? this.prisma.ficoArPayment.aggregate({
                      where: {
                          companyId: query.companyId,
                          status: 'POSTED',
                          paymentMethodCode: 'MARKETPLACE_SETTLEMENT',
                          paymentDate: { gte: fromDate, lte: toDate },
                      },
                      _sum: { cashAmount: true },
                      _count: true,
                  })
                : Promise.resolve({ _sum: { cashAmount: null }, _count: 0 }),
            this.prisma.mmAccountingEvent.count({
                where: {
                    companyId: query.companyId,
                    sourceModule: 'SD',
                    status: { in: ['FAILED', 'DEAD_LETTER', 'PENDING'] },
                },
            }),
            this.getAging(
                query.companyId,
                asOfDate.toISOString().slice(0, 10),
                user,
            ),
        ])

        let totalOutstanding = new Decimal(0)
        let totalOverdue = new Decimal(0)
        let advanceBalance = new Decimal(0)
        let unappliedBalance = new Decimal(0)

        for (const item of openItems) {
            const amount = money(item.openAmount)
            if (item.direction === 'DEBIT') {
                totalOutstanding = totalOutstanding.plus(amount)
                const { overdueDays } = this.agingDayMetrics(
                    asOfDate,
                    item.dueDate,
                    item.baselineDate,
                )
                if (overdueDays > 0) totalOverdue = totalOverdue.plus(amount)
            } else if (item.direction === 'CREDIT') {
                if (item.itemType === 'UNAPPLIED_RECEIPT') {
                    unappliedBalance = unappliedBalance.plus(amount)
                } else if (
                    item.itemType === 'ADVANCE' ||
                    item.itemType === 'CREDIT_MEMO'
                ) {
                    advanceBalance = advanceBalance.plus(amount)
                } else {
                    advanceBalance = advanceBalance.plus(amount)
                }
            }
        }

        const profiles = await this.prisma.ficoArCreditProfile.findMany({
            where: { companyId: query.companyId },
            select: { creditLimit: true, creditExposure: true, availableCredit: true },
        })
        const creditLimit = profiles.reduce(
            (s, p) => s.plus(money(p.creditLimit)),
            new Decimal(0),
        )
        const creditExposure = profiles.reduce(
            (s, p) => s.plus(money(p.creditExposure)),
            new Decimal(0),
        )

        return {
            companyId: query.companyId,
            baseCurrency,
            asOfDate,
            totalOutstanding: totalOutstanding.toString(),
            totalOverdue: totalOverdue.toString(),
            collectionsInPeriod: money(customerCollections._sum.cashAmount).toString(),
            collectionsCount: customerCollections._count,
            marketplacePayoutsInPeriod: money(marketplacePayouts._sum.cashAmount).toString(),
            marketplacePayoutsCount: marketplacePayouts._count,
            actualCashReceiptsInPeriod: money(customerCollections._sum.cashAmount)
                .plus(money(marketplacePayouts._sum.cashAmount))
                .toString(),
            customerAdvanceBalance: advanceBalance.toString(),
            unappliedReceiptBalance: unappliedBalance.toString(),
            creditLimit: creditLimit.toString(),
            creditExposure: creditExposure.toString(),
            availableCredit: creditLimit.minus(creditExposure).toString(),
            postingExceptions: exceptions,
            agingBuckets: aging.buckets,
            totalReceivable: aging.totalReceivable,
        }
    }

    async registerPosChargeOpenItemFromJournal(input: {
        companyId: string
        salesOrderId: string
        journalEntryId: string
        outstandingBalance?: string | number | null
        currencyCode?: string
        postingDate?: string | Date
    }): Promise<ArPostingResult> {
        const outstandingHint = money(input.outstandingBalance)
        if (
            input.outstandingBalance != null &&
            !outstandingHint.gt(MONEY_TOLERANCE)
        ) {
            return {
                created: false,
                duplicate: false,
                skipped: true,
                skipReason: 'POS sale has no outstanding receivable balance.',
            }
        }

        const existingByOrder = await this.prisma.ficoArDocument.findUnique({
            where: { sourceSalesOrderId: input.salesOrderId },
            select: { id: true, journalEntryId: true, status: true },
        })
        if (existingByOrder) {
            return {
                created: false,
                duplicate: true,
                journalEntryId: existingByOrder.journalEntryId,
            }
        }

        const existingByJournal = await this.prisma.ficoArDocument.findUnique({
            where: { journalEntryId: input.journalEntryId },
            select: { id: true, journalEntryId: true },
        })
        if (existingByJournal) {
            return {
                created: false,
                duplicate: true,
                journalEntryId: existingByJournal.journalEntryId,
            }
        }

        const order = await this.prisma.sdSalesOrder.findUnique({
            where: { id: input.salesOrderId },
            select: {
                id: true,
                orderNumber: true,
                companyId: true,
                customerId: true,
                currency: true,
                totalAmount: true,
                taxAmount: true,
                outstandingBalance: true,
                dueDate: true,
                createdAt: true,
                lines: { select: { taxAmount: true } },
            },
        })
        if (!order) {
            throw new NotFoundException('Sales order not found for POS AR open item.')
        }
        if (order.companyId && order.companyId !== input.companyId) {
            throw new BadRequestException(
                'Sales order company does not match the accounting event.',
            )
        }
        if (!order.customerId) {
            throw new BadRequestException(
                'POS sale has no customer identity for Accounts Receivable.',
            )
        }

        const receivable = await this.prisma.sdPosReceivable.findFirst({
            where: { salesOrderId: order.id },
            select: {
                id: true,
                originalAmount: true,
                balance: true,
                dueDate: true,
                status: true,
            },
        })

        const openAmount = money(
            receivable?.balance ??
                order.outstandingBalance ??
                input.outstandingBalance ??
                0,
        )
        if (!openAmount.gt(MONEY_TOLERANCE)) {
            return {
                created: false,
                duplicate: false,
                skipped: true,
                skipReason: 'POS sale has no outstanding receivable balance.',
            }
        }

        const customer = await this.prisma.sdCustomer.findUnique({
            where: { id: order.customerId },
            select: { id: true },
        })
        if (!customer) {
            throw new BadRequestException(
                'Customer master not found for POS Accounts Receivable.',
            )
        }

        const journal = await this.prisma.ficoJournalEntry.findUnique({
            where: { id: input.journalEntryId },
            select: {
                id: true,
                companyId: true,
                postingDate: true,
                documentDate: true,
                currencyCode: true,
                status: true,
                lines: {
                    select: {
                        glAccountId: true,
                        debitAmount: true,
                        creditAmount: true,
                    },
                },
            },
        })
        if (!journal || journal.companyId !== input.companyId) {
            throw new NotFoundException(
                'POS revenue journal not found for AR open-item attach.',
            )
        }
        if (journal.status !== 'POSTED') {
            throw new BadRequestException(
                'POS revenue journal must be posted before AR open-item attach.',
            )
        }

        const settings = await this.loadCompanyAccounts(input.companyId)
        const resolvedReceivableAccountId = await this.resolveRuleAccount(
            input.companyId,
            day(journal.postingDate),
            (journal.currencyCode || 'PHP').toUpperCase(),
            'ACCOUNTS_RECEIVABLE',
            'DEBIT',
            settings.defaultReceivableAccountId,
        )
        // A partial POS sale has multiple debit lines (for example cash and
        // AR). Never attach the first debit line as the AR reconciliation
        // account; identify the actual receivable line from the same account
        // determination used by the posting engine.
        const arLine = journal.lines.find(
            (line) =>
                line.glAccountId === resolvedReceivableAccountId &&
                money(line.debitAmount).gt(MONEY_TOLERANCE),
        )
        const receivableAccountId = arLine?.glAccountId
        if (!receivableAccountId) {
            throw new BadRequestException(
                'POS revenue journal does not contain the determined Accounts Receivable debit line.',
            )
        }
        const receivableGl = await this.prisma.ficoGlAccount.findUnique({
            where: { id: receivableAccountId },
            select: { id: true, accountCode: true },
        })
        if (!receivableGl) {
            throw new BadRequestException('Receivable G/L account was not found.')
        }

        const postingDate = day(
            input.postingDate ?? journal.postingDate ?? order.createdAt,
        )
        const documentDate = day(journal.documentDate ?? postingDate)
        const baselineDate = postingDate
        const dueDate = day(
            receivable?.dueDate ?? order.dueDate ?? this.addDays(baselineDate, 7),
        )
        const currencyCode = (
            input.currencyCode ||
            order.currency ||
            journal.currencyCode ||
            'PHP'
        ).toUpperCase()
        const taxAmount = (order.lines ?? []).reduce(
            (sum, line) => sum.plus(line.taxAmount ?? 0),
            new Decimal(0),
        )
        const grossAmount = money(receivable?.originalAmount ?? openAmount)
        const netAmount = Decimal.max(grossAmount.minus(taxAmount), new Decimal(0))

        await this.prisma.$transaction(async (tx) => {
            const arTx = tx as ArTx
            const document = await arTx.ficoArDocument.create({
                data: {
                    companyId: input.companyId,
                    customerId: order.customerId,
                    sourceSalesInvoiceId: null,
                    sourceSalesOrderId: order.id,
                    sourcePosReceivableId: receivable?.id ?? null,
                    journalEntryId: journal.id,
                    documentType: 'POS_CHARGE',
                    status: 'POSTED',
                    referenceNumber: order.orderNumber,
                    documentDate,
                    postingDate,
                    baselineDate,
                    dueDate,
                    currencyCode,
                    netAmount,
                    taxAmount,
                    grossAmount,
                    receivableAmount: openAmount,
                    reconciliationAccountId: receivableGl.id,
                    reconciliationAccountCode: receivableGl.accountCode,
                    createdBy: null,
                },
            })
            const openStatus =
                openAmount.plus(MONEY_TOLERANCE).lt(grossAmount)
                    ? 'PARTIALLY_CLEARED'
                    : 'OPEN'
            await arTx.ficoArOpenItem.create({
                data: {
                    companyId: input.companyId,
                    customerId: order.customerId,
                    documentId: document.id,
                    reconciliationAccountId: receivableGl.id,
                    itemType: 'POS_CHARGE',
                    direction: 'DEBIT',
                    originalAmount: grossAmount,
                    openAmount,
                    currencyCode,
                    baselineDate,
                    dueDate,
                    status: openStatus,
                },
            })
            await arTx.ficoAccountingAuditLog.create({
                data: {
                    companyId: input.companyId,
                    actorId: null,
                    action: 'AR_POS_CHARGE_ATTACH',
                    entityType: 'FicoArDocument',
                    entityId: document.id,
                    newValues: {
                        salesOrderId: order.id,
                        orderNumber: order.orderNumber,
                        journalEntryId: journal.id,
                        receivableAmount: openAmount.toString(),
                        dueDate: dueDate.toISOString().slice(0, 10),
                        sourcePosReceivableId: receivable?.id ?? null,
                    },
                },
            })
        })

        return {
            created: true,
            duplicate: false,
            journalEntryId: journal.id,
        }
    }

    /**
     * Synchronizes the authoritative AR open item after an SD POS payment
     * correction journal posts. This is a subledger reclassification, not a
     * second revenue posting and not a collection.
     */
    async syncPosPaymentCorrectionInTransaction(
        tx: Prisma.TransactionClient,
        input: {
            companyId: string
            salesOrderId: string
            correctionId: string
            journalEntryId: string
            newOutstanding: string | number
            currencyCode?: string
            postingDate: Date
            dueDate?: Date | null
            sourcePosReceivableId?: string | null
            actorId?: string | null
            receivableAccountId?: string | null
        },
    ): Promise<void> {
        const arTx = tx as ArTx
        const order = await arTx.ficoArDocument.findUnique({
            where: { sourceSalesOrderId: input.salesOrderId },
            include: { openItem: true },
        })
        const salesOrder = await tx.sdSalesOrder.findUnique({
            where: { id: input.salesOrderId },
            select: {
                id: true,
                orderNumber: true,
                companyId: true,
                customerId: true,
                currency: true,
                dueDate: true,
            },
        })
        if (!salesOrder) {
            throw new NotFoundException(
                'Sales order not found for POS payment correction AR sync.',
            )
        }
        if (salesOrder.companyId !== input.companyId) {
            throw new BadRequestException(
                'Sales order company does not match the POS payment correction.',
            )
        }
        if (order?.status === 'REVERSED') {
            throw new BadRequestException(
                'Cannot synchronize a reversed Accounts Receivable document from a POS payment correction.',
            )
        }

        const openAmount = money(input.newOutstanding)
        if (!order && !openAmount.gt(MONEY_TOLERANCE)) return

        let openItem = order?.openItem ?? null
        if (openItem) {
            const previousOriginal = money(openItem.originalAmount)
            const nextOriginal = Decimal.max(previousOriginal, openAmount)
            const settledAmount = Decimal.max(
                nextOriginal.minus(openAmount),
                new Decimal(0),
            )
            const cleared = !openAmount.gt(MONEY_TOLERANCE)
            await arTx.ficoArOpenItem.update({
                where: { id: openItem.id },
                data: {
                    originalAmount: nextOriginal,
                    settledAmount,
                    openAmount,
                    status: cleared ? 'CLEARED' : settledAmount.gt(0) ? 'PARTIALLY_CLEARED' : 'OPEN',
                    clearedAt: cleared ? new Date() : null,
                },
            })
        } else if (openAmount.gt(MONEY_TOLERANCE)) {
            const journal = await tx.ficoJournalEntry.findUnique({
                where: { id: input.journalEntryId },
                select: { postingDate: true, documentDate: true, currencyCode: true },
            })
            if (!journal) {
                throw new NotFoundException(
                    'Payment correction journal not found for AR synchronization.',
                )
            }
            const accountId =
                input.receivableAccountId ??
                order?.reconciliationAccountId ??
                (
                    await this.resolveRuleAccount(
                        input.companyId,
                        day(journal.postingDate),
                        journal.currencyCode || input.currencyCode || 'PHP',
                        'ACCOUNTS_RECEIVABLE',
                        'DEBIT',
                        null,
                    )
                )
            const account = await tx.ficoGlAccount.findUnique({
                where: { id: accountId },
                select: { id: true, accountCode: true },
            })
            if (!account) {
                throw new BadRequestException(
                    'Receivable G/L account was not found for payment correction.',
                )
            }
            const postingDate = day(input.postingDate)
            const dueDate = day(
                input.dueDate ?? salesOrder.dueDate ?? this.addDays(postingDate, 7),
            )
            const documentId = order?.id ?? (await arTx.ficoArDocument.create({
                data: {
                    companyId: input.companyId,
                    customerId: salesOrder.customerId,
                    sourceSalesOrderId: salesOrder.id,
                    sourcePosReceivableId: input.sourcePosReceivableId ?? null,
                    journalEntryId: input.journalEntryId,
                    documentType: 'POS_PAYMENT_CORRECTION',
                    status: 'POSTED',
                    referenceNumber: salesOrder.orderNumber,
                    reasonCode: 'PAYMENT_CORRECTION',
                    reasonDetail: input.correctionId,
                    documentDate: day(journal.documentDate ?? postingDate),
                    postingDate,
                    baselineDate: postingDate,
                    dueDate,
                    currencyCode: (input.currencyCode ?? journal.currencyCode ?? 'PHP').toUpperCase(),
                    netAmount: openAmount,
                    taxAmount: new Decimal(0),
                    grossAmount: openAmount,
                    receivableAmount: openAmount,
                    reconciliationAccountId: account.id,
                    reconciliationAccountCode: account.accountCode,
                    createdBy: input.actorId ?? null,
                },
            })).id
            openItem = await arTx.ficoArOpenItem.create({
                data: {
                    companyId: input.companyId,
                    customerId: salesOrder.customerId,
                    documentId,
                    reconciliationAccountId: account.id,
                    itemType: 'POS_PAYMENT_CORRECTION',
                    direction: 'DEBIT',
                    originalAmount: openAmount,
                    settledAmount: new Decimal(0),
                    openAmount,
                    currencyCode: (input.currencyCode ?? journal.currencyCode ?? 'PHP').toUpperCase(),
                    baselineDate: postingDate,
                    dueDate,
                    status: 'OPEN',
                },
            })
        }

        await arTx.ficoAccountingAuditLog.create({
            data: {
                companyId: input.companyId,
                actorId: input.actorId ?? null,
                action: 'AR_POS_PAYMENT_CORRECTION_SYNC',
                entityType: 'FicoArDocument',
                entityId: order?.id ?? null,
                reason: 'Authorized POS payment correction',
                newValues: {
                    salesOrderId: input.salesOrderId,
                    correctionId: input.correctionId,
                    journalEntryId: input.journalEntryId,
                    openAmount: openAmount.toString(),
                    openItemId: openItem?.id ?? null,
                },
            },
        })
    }

    /**
     * After ExtPlatformSaleApproved revenue journal posts: create marketplace AR
     * open item (subledger only — revenue journal already debited AR control).
     */
    async registerMarketplaceReceivableFromJournal(input: {
        companyId: string
        transactionId: string
        journalEntryId: string
        currencyCode?: string
        postingDate?: string | Date
    }): Promise<ArPostingResult> {
        const existingByTx = await this.prisma.ficoArDocument.findUnique({
            where: { sourceExtPlatformTransactionId: input.transactionId },
            select: { id: true, journalEntryId: true },
        })
        if (existingByTx) {
            return {
                created: false,
                duplicate: true,
                journalEntryId: existingByTx.journalEntryId,
            }
        }

        const existingByJournal = await this.prisma.ficoArDocument.findUnique({
            where: { journalEntryId: input.journalEntryId },
            select: { id: true, journalEntryId: true },
        })
        if (existingByJournal) {
            return {
                created: false,
                duplicate: true,
                journalEntryId: existingByJournal.journalEntryId,
            }
        }

        const tx = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: input.transactionId },
            include: {
                salesSource: {
                    select: {
                        code: true,
                        name: true,
                        counterpartyCustomerId: true,
                    },
                },
                shop: {
                    select: {
                        id: true,
                        companyId: true,
                        marketplaceCustomerId: true,
                    },
                },
                lines: { select: { taxAmount: true } },
            },
        })
        if (!tx) {
            throw new NotFoundException('External platform transaction not found for AR.')
        }
        if (tx.companyId !== input.companyId) {
            throw new BadRequestException(
                'Transaction company does not match the accounting event.',
            )
        }

        const customerId = await this.resolveMarketplaceCustomerId(tx)
        const customerCompanyAccount = await this.prisma.ficoCustomerCompanyAccount.findUnique({
            where: { customerId_companyId: { customerId, companyId: input.companyId } },
            select: { id: true, reconciliationAccountId: true, paymentTermsId: true, paymentTerms: { select: { dueDays: true } }, postingBlocked: true, status: true },
        })
        if (!customerCompanyAccount || customerCompanyAccount.status !== 'ACTIVE' || customerCompanyAccount.postingBlocked || !customerCompanyAccount.reconciliationAccountId) {
            throw new BadRequestException('Marketplace counterparty needs an active, posting-enabled FICO customer company account with a reconciliation account. Configure the customer company account before retrying.')
        }
        const journal = await this.prisma.ficoJournalEntry.findUnique({
            where: { id: input.journalEntryId },
            select: {
                id: true,
                companyId: true,
                postingDate: true,
                documentDate: true,
                currencyCode: true,
                status: true,
                lines: {
                    select: {
                        glAccountId: true,
                        debitAmount: true,
                        creditAmount: true,
                    },
                },
            },
        })
        if (!journal || journal.companyId !== input.companyId) {
            throw new NotFoundException(
                'Marketplace revenue journal not found for AR attach.',
            )
        }
        if (journal.status !== 'POSTED') {
            throw new BadRequestException(
                'Revenue journal must be posted before AR subledger attach.',
            )
        }

        const grossAmount = money(tx.grandTotal)
        if (!grossAmount.gt(MONEY_TOLERANCE)) {
            return {
                created: false,
                duplicate: false,
                skipped: true,
                skipReason: 'Marketplace sale has no receivable amount.',
            }
        }

        const settings = await this.loadCompanyAccounts(input.companyId)
        const arLine = journal.lines.find((line) =>
            money(line.debitAmount).gt(MONEY_TOLERANCE),
        )
        const receivableAccountId =
            arLine?.glAccountId ??
            settings.defaultReceivableAccountId ??
            (await this.resolveRuleAccount(
                input.companyId,
                day(journal.postingDate),
                (journal.currencyCode || 'PHP').toUpperCase(),
                'ACCOUNTS_RECEIVABLE',
                'DEBIT',
                settings.defaultReceivableAccountId,
            ))
        const receivableGl = await this.prisma.ficoGlAccount.findUnique({
            where: { id: receivableAccountId },
            select: { id: true, accountCode: true },
        })
        if (!receivableGl) {
            throw new BadRequestException('Receivable G/L account was not found.')
        }
        if (customerCompanyAccount.reconciliationAccountId !== receivableGl.id) {
            throw new BadRequestException(
                `Marketplace customer reconciliation account (${customerCompanyAccount.reconciliationAccountId}) does not match the already-posted revenue journal receivable account (${receivableGl.id}). Correct the customer company account or post an authorized corrective journal before retrying AR attachment.`,
            )
        }

        const taxAmount = tx.lines.reduce(
            (sum, line) => sum.plus(line.taxAmount ?? 0),
            new Decimal(0),
        )
        const netAmount = Decimal.max(grossAmount.minus(taxAmount), new Decimal(0))
        const postingDate = day(
            input.postingDate ?? journal.postingDate ?? tx.transactionDate,
        )
        const documentDate = day(journal.documentDate ?? postingDate)
        const baselineDate = postingDate
        const dueDate = this.addDays(baselineDate, customerCompanyAccount.paymentTerms?.dueDays ?? 30)
        const currencyCode = (
            input.currencyCode ||
            tx.currency ||
            journal.currencyCode ||
            'PHP'
        ).toUpperCase()

        await this.prisma.$transaction(async (txPrisma) => {
            const arTx = txPrisma as ArTx
            const document = await arTx.ficoArDocument.create({
                data: {
                    companyId: input.companyId,
                    customerId,
                    customerCompanyAccountId: customerCompanyAccount.id,
                    sourceExtPlatformTransactionId: tx.id,
                    journalEntryId: journal.id,
                    documentType: 'MARKETPLACE_SALE',
                    status: 'POSTED',
                    referenceNumber: tx.transactionNumber,
                    documentDate,
                    postingDate,
                    baselineDate,
                    dueDate,
                    currencyCode,
                    netAmount,
                    taxAmount,
                    grossAmount,
                    receivableAmount: grossAmount,
                    reconciliationAccountId: receivableGl.id,
                    reconciliationAccountCode: receivableGl.accountCode,
                    createdBy: null,
                },
            })
            await arTx.ficoArOpenItem.create({
                data: {
                    companyId: input.companyId,
                    customerId,
                    documentId: document.id,
                    reconciliationAccountId: receivableGl.id,
                    itemType: 'MARKETPLACE_RECEIVABLE',
                    direction: 'DEBIT',
                    originalAmount: grossAmount,
                    settledAmount: new Decimal(0),
                    openAmount: grossAmount,
                    currencyCode,
                    baselineDate,
                    dueDate,
                    status: 'OPEN',
                },
            })
            await arTx.ficoAccountingAuditLog.create({
                data: {
                    companyId: input.companyId,
                    actorId: null,
                    action: 'AR_MARKETPLACE_ATTACH',
                    entityType: 'FicoArDocument',
                    entityId: document.id,
                    newValues: {
                        transactionId: tx.id,
                        transactionNumber: tx.transactionNumber,
                        salesSourceCode: tx.salesSource.code,
                        journalEntryId: journal.id,
                        receivableAmount: grossAmount.toString(),
                    },
                },
            })
        })

        await this.recalculateCreditExposure(input.companyId, customerId)

        return {
            created: true,
            duplicate: false,
            journalEntryId: journal.id,
        }
    }

  async applyMarketplaceSettlementToOpenItem(input: {
        companyId: string
        transactionId: string
        clearingJournalEntryId: string
    clearedAmount: string | number
  }): Promise<{ remaining: string; status: string; duplicate: boolean }> {
        const document = await this.prisma.ficoArDocument.findUnique({
            where: { sourceExtPlatformTransactionId: input.transactionId },
            include: { openItem: true },
        })
        if (!document?.openItem) {
            throw new NotFoundException(
                'Marketplace AR open item not found for settlement.',
            )
        }

        const clearAmount = money(input.clearedAmount)
    if (!clearAmount.gt(0)) {
        throw new BadRequestException('Marketplace settlement amount must be greater than zero.')
    }
        const openItem = document.openItem
    if (document.companyId !== input.companyId) {
        throw new BadRequestException('Marketplace settlement company does not match the AR document.')
    }
    if (document.clearingJournalEntryId === input.clearingJournalEntryId) {
        return {
            remaining: money(openItem.openAmount).toString(),
            status: openItem.status,
            duplicate: true,
        }
    }
    const currentOpen = money(openItem.openAmount)
    if (clearAmount.minus(currentOpen).gt(MONEY_TOLERANCE)) {
        throw new BadRequestException(
            `Marketplace settlement (${clearAmount}) exceeds outstanding AR (${currentOpen}).`,
        )
    }
    const remaining = currentOpen.minus(clearAmount)
        const newStatus = remaining.lte(MONEY_TOLERANCE) ? 'CLEARED' : 'PARTIALLY_CLEARED'

        await this.prisma.$transaction(async (txPrisma) => {
            const arTx = txPrisma as ArTx
            await arTx.ficoArOpenItem.update({
                where: { id: openItem.id },
                data: {
                    openAmount: Decimal.max(remaining, new Decimal(0)),
                    settledAmount: { increment: clearAmount },
                    status: newStatus,
                    clearedAt: newStatus === 'CLEARED' ? new Date() : openItem.clearedAt,
                },
            })
            await arTx.ficoArDocument.update({
                where: { id: document.id },
                data: { clearingJournalEntryId: input.clearingJournalEntryId },
            })
            await arTx.ficoAccountingAuditLog.create({
                data: {
                    companyId: input.companyId,
                    actorId: null,
                    action: 'AR_MARKETPLACE_SETTLEMENT_CLEAR',
                    entityType: 'FicoArDocument',
                    entityId: document.id,
                    newValues: {
                        transactionId: input.transactionId,
                        clearingJournalEntryId: input.clearingJournalEntryId,
                        clearedAmount: clearAmount.toString(),
                    },
                },
            })
        })
        await this.recalculateCreditExposure(input.companyId, document.customerId)
        return {
            remaining: Decimal.max(remaining, new Decimal(0)).toString(),
            status: newStatus,
            duplicate: false,
        }
    }

    async applyMarketplaceFeeDeduction(input: {
        companyId: string
        transactionId: string
        journalEntryId: string
        amount: string | number
    }): Promise<{ remaining: string; status: string; duplicate: boolean }> {
        const amount = money(input.amount)
        if (!amount.gt(0)) throw new BadRequestException('Marketplace fee deduction must be greater than zero.')
        const existing = await this.prisma.ficoArMarketplaceFeeDeduction.findUnique({
            where: { journalEntryId: input.journalEntryId },
            select: { id: true, arDocument: { select: { openItem: { select: { openAmount: true, status: true } } } } },
        })
        if (existing) {
            const item = existing.arDocument.openItem
            return { remaining: money(item?.openAmount ?? 0).toString(), status: item?.status ?? 'CLEARED', duplicate: true }
        }

        const document = await this.prisma.ficoArDocument.findUnique({
            where: { sourceExtPlatformTransactionId: input.transactionId },
            include: { openItem: true },
        })
        if (!document?.openItem || document.companyId !== input.companyId) {
            throw new BadRequestException('Marketplace AR open item must exist in the same company before fee deduction can be applied.')
        }
        const open = money(document.openItem.openAmount)
        if (amount.minus(open).gt(MONEY_TOLERANCE)) {
            throw new BadRequestException(`Platform fee deduction (${amount}) exceeds marketplace AR open amount (${open}).`)
        }
        const remaining = Decimal.max(open.minus(amount), new Decimal(0))
        const status = remaining.lte(MONEY_TOLERANCE) ? 'CLEARED' : 'PARTIALLY_CLEARED'
        await this.prisma.$transaction(async (tx) => {
            const current = await tx.ficoArMarketplaceFeeDeduction.findUnique({ where: { journalEntryId: input.journalEntryId }, select: { id: true } })
            if (current) return
            await tx.ficoArOpenItem.update({
                where: { id: document.openItem!.id },
                data: {
                    openAmount: remaining,
                    settledAmount: money(document.openItem!.settledAmount).plus(amount),
                    status,
                    clearedAt: status === 'CLEARED' ? new Date() : null,
                },
            })
            await tx.ficoArMarketplaceFeeDeduction.create({
                data: { companyId: input.companyId, arDocumentId: document.id, journalEntryId: input.journalEntryId, amount },
            })
            await tx.ficoAccountingAuditLog.create({
                data: { companyId: input.companyId, action: 'AR_MARKETPLACE_FEE_DEDUCTION', entityType: 'FicoArDocument', entityId: document.id, newValues: { journalEntryId: input.journalEntryId, amount: amount.toString(), remaining: remaining.toString() } },
            })
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
        await this.recalculateCreditExposure(input.companyId, document.customerId)
        return { remaining: remaining.toString(), status, duplicate: false }
    }

    /**
     * Reverses one posted AT_CONFIRMATION fee event as a FICO journal and
     * restores its marketplace AR deduction in the same accounting workflow.
     * A fee event may contain several snapshots; they are reversed together.
     */
    async reverseExternalPlatformFeeJournal(input: {
        transactionId: string
        snapshotId: string
        dto: ReverseJournalEntryDto
        user: AuthRequestUser
    }) {
        if (!input.dto.reason?.trim() || input.dto.reason.trim().length < 3) {
            throw new BadRequestException('Enter a reversal reason of at least 3 characters.')
        }
        const fee = await this.prisma.sdExternalPlatformTransactionFee.findFirst({
            where: { id: input.snapshotId, transactionId: input.transactionId },
            include: { transaction: { select: { companyId: true, settlementStatus: true } } },
        })
        if (!fee) throw new NotFoundException('External platform fee snapshot not found.')
        if (fee.companyId && fee.companyId !== input.dto.companyId) {
            throw new BadRequestException('Fee snapshot company does not match the reversal company.')
        }
        if (fee.transaction.companyId !== input.dto.companyId) {
            throw new BadRequestException('Transaction company does not match the reversal company.')
        }
        await this.access.assertAccess(input.user, fee.transaction.companyId)
        if (fee.recognitionPolicy !== 'AT_CONFIRMATION') {
            throw new BadRequestException('Settlement-recognized fees are part of the marketplace payout journal. Reverse the payout through FICO settlement accounting.')
        }
        if (fee.transaction.settlementStatus !== 'PENDING') {
            throw new BadRequestException('Fee reversals are blocked after marketplace payout clearing. Reverse the settlement through FICO before reversing its fee posting.')
        }
        if (fee.reversalJournalEntryId) {
            return {
                created: false,
                duplicate: true,
                originalJournalEntryId: fee.journalEntryId,
                reversalJournalEntryId: fee.reversalJournalEntryId,
            }
        }
        if (!fee.journalEntryId || fee.postingStatus !== 'POSTED') {
            throw new BadRequestException('Only posted fee accounting can be reversed.')
        }
        const group = await this.prisma.sdExternalPlatformTransactionFee.findMany({
            where: { transactionId: fee.transactionId, journalEntryId: fee.journalEntryId },
            select: { id: true, postingStatus: true, recognitionPolicy: true },
        })
        if (!group.length || group.some((item) => item.postingStatus !== 'POSTED' || item.recognitionPolicy !== 'AT_CONFIRMATION')) {
            throw new BadRequestException('All fee snapshots on the source FICO journal must be posted confirmation-recognized fees before reversing the journal.')
        }

        const originalJournalEntryId = fee.journalEntryId
        const result = await this.journal.reverseEntry(
            originalJournalEntryId,
            {
                companyId: input.dto.companyId,
                reason: input.dto.reason.trim(),
                postingDate: input.dto.postingDate,
            },
            input.user,
            {
                operationalSourceReversal: true,
                arSubledgerReversal: true,
                afterReverse: async (tx, { original, reversal }) => {
                    await this.completeMarketplaceFeeReversal(tx, {
                        companyId: fee.transaction.companyId,
                        transactionId: fee.transactionId,
                        originalJournalEntryId: original.id,
                        reversalJournalEntryId: reversal.id,
                        reason: input.dto.reason.trim(),
                        actorId: input.user.id ?? null,
                    })
                },
            },
        )

        // If an authorized FICO user already reversed the journal directly,
        // recover the subledger/snapshot link idempotently from that reversal.
        await this.prisma.$transaction(async (tx) => {
            await this.completeMarketplaceFeeReversal(tx, {
                companyId: fee.transaction.companyId,
                transactionId: fee.transactionId,
                originalJournalEntryId,
                reversalJournalEntryId: result.reversalId,
                reason: input.dto.reason.trim(),
                actorId: input.user.id ?? null,
            })
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
        const arDocument = await this.prisma.ficoArDocument.findUnique({
            where: { sourceExtPlatformTransactionId: fee.transactionId },
            select: { customerId: true },
        })
        if (arDocument) await this.recalculateCreditExposure(fee.transaction.companyId, arDocument.customerId)
        return {
            created: !result.originalStatus || result.originalStatus !== 'REVERSED',
            duplicate: result.originalStatus === 'REVERSED',
            originalJournalEntryId,
            reversalJournalEntryId: result.reversalId,
            reversalDocumentNumber: result.reversalDocumentNumber,
        }
    }

    private async completeMarketplaceFeeReversal(
        tx: Prisma.TransactionClient,
        input: {
            companyId: string
            transactionId: string
            originalJournalEntryId: string
            reversalJournalEntryId: string
            reason: string
            actorId: string | null
        },
    ) {
        let changed = false
        const deduction = await tx.ficoArMarketplaceFeeDeduction.findUnique({
            where: { journalEntryId: input.originalJournalEntryId },
            include: { arDocument: { include: { openItem: true } } },
        })
        if (deduction?.status === 'APPLIED' && !deduction.arDocument.openItem) {
            throw new BadRequestException('Marketplace fee AR deduction has no open item to restore.')
        }
        if (deduction?.status === 'APPLIED' && deduction.arDocument.openItem) {
            const openItem = deduction.arDocument.openItem
            const amount = money(deduction.amount)
            const openAmount = money(openItem.openAmount)
            const settledAmount = money(openItem.settledAmount)
            const appliedFeeDeductions = await tx.ficoArMarketplaceFeeDeduction.aggregate({
                where: { arDocumentId: deduction.arDocumentId, status: 'APPLIED' },
                _sum: { amount: true },
            })
            const nonFeeClearings = Decimal.max(
                settledAmount.minus(money(appliedFeeDeductions._sum.amount ?? 0)),
                new Decimal(0),
            )
            if (nonFeeClearings.gt(MONEY_TOLERANCE)) {
                throw new BadRequestException('This fee deduction has later AR clearings. Reverse those authorized clearings before reversing the fee journal.')
            }
            const restoredOpenAmount = openAmount.plus(amount)
            if (restoredOpenAmount.minus(money(openItem.originalAmount)).gt(MONEY_TOLERANCE)) {
                throw new BadRequestException('Reversing this fee deduction would exceed the original marketplace AR balance.')
            }
            const restoredSettledAmount = Decimal.max(settledAmount.minus(amount), new Decimal(0))
            const restoredStatus = restoredSettledAmount.lte(MONEY_TOLERANCE)
                ? 'OPEN'
                : 'PARTIALLY_CLEARED'
            await tx.ficoArOpenItem.update({
                where: { id: openItem.id },
                data: {
                    openAmount: restoredOpenAmount,
                    settledAmount: restoredSettledAmount,
                    status: restoredStatus,
                    clearedAt: null,
                },
            })
            await tx.ficoArMarketplaceFeeDeduction.update({
                where: { id: deduction.id },
                data: {
                    status: 'REVERSED',
                    reversalJournalEntryId: input.reversalJournalEntryId,
                    reversalReason: input.reason,
                    reversedAt: new Date(),
                    reversedBy: input.actorId,
                },
            })
            changed = true
        }
        const snapshots = await tx.sdExternalPlatformTransactionFee.updateMany({
            where: {
                transactionId: input.transactionId,
                journalEntryId: input.originalJournalEntryId,
                postingStatus: 'POSTED',
            },
            data: {
                postingStatus: 'REVERSED',
                reversalJournalEntryId: input.reversalJournalEntryId,
            },
        })
        changed = changed || snapshots.count > 0
        if (!changed) return
        await tx.ficoAccountingAuditLog.create({
            data: {
                companyId: input.companyId,
                actorId: input.actorId,
                action: 'AR_MARKETPLACE_FEE_REVERSAL',
                entityType: 'FicoArMarketplaceFeeDeduction',
                entityId: deduction?.id ?? input.originalJournalEntryId,
                newValues: {
                    transactionId: input.transactionId,
                    originalJournalEntryId: input.originalJournalEntryId,
                    reversalJournalEntryId: input.reversalJournalEntryId,
                    reason: input.reason,
                    subledgerRestored: deduction?.status === 'APPLIED',
                },
            },
        })
    }

    private async resolveMarketplaceCustomerId(tx: {
        companyId: string
        shop: {
            id: string
            companyId: string
            marketplaceCustomerId: string | null
        } | null
        salesSource: {
            code: string
            name: string
            counterpartyCustomerId: string | null
        }
    }): Promise<string> {
        const customerId = tx.shop?.marketplaceCustomerId ?? tx.salesSource.counterpartyCustomerId
        if (tx.shop && tx.shop.companyId !== tx.companyId) {
            throw new BadRequestException(
                'Connected shop company does not match the transaction company.',
            )
        }
        if (customerId) {
            const customer = await this.prisma.sdCustomer.findFirst({
                where: { id: customerId, status: 'ACTIVE' },
                select: {
                    id: true,
                    ficoCustomerCompanyAccounts: {
                        where: { companyId: tx.companyId, status: 'ACTIVE' },
                        select: { id: true, reconciliationAccountId: true },
                    },
                },
            })
            if (!customer) {
                throw new BadRequestException(
                    'Marketplace counterparty is inactive or does not exist. Select an active customer/business partner in the shop or sales source accounting settings.',
                )
            }
            const companyAccount = customer.ficoCustomerCompanyAccounts[0]
            if (!companyAccount?.reconciliationAccountId) {
                throw new BadRequestException(
                    `Marketplace counterparty ${customerId} has no active FICO company account or reconciliation account for this company. Configure its customer company account before retrying.`,
                )
            }
            return customer.id
        }
        if (tx.salesSource.counterpartyCustomerId) {
            return tx.salesSource.counterpartyCustomerId
        }
        const fallbackNumber = `MP-${tx.salesSource.code}`
        const fallback = await this.prisma.sdCustomer.findFirst({
            where: { customerNumber: fallbackNumber, status: 'ACTIVE' },
            select: { id: true },
        })
        if (fallback) return fallback.id
        throw new BadRequestException(
            `Marketplace receivable cannot use the end customer. Assign a marketplace counterparty to sales source ${tx.salesSource.name} (${tx.salesSource.code}) or create customer ${fallbackNumber}.`,
        )
    }

    /**
     * Repair/backfill helper only. Authoritative POS collection allocation is
     * `postPosCollection`. Never reduce open amounts when a payment already exists.
     */
    async applyPosCollectionToOpenItem(input: {
        companyId: string
        collectionId: string
        journalEntryId: string
        collectedAmount?: string | number | null
    }): Promise<ArPostingResult> {
        const existingPayment = await this.prisma.ficoArPayment.findUnique({
            where: { journalEntryId: input.journalEntryId },
            select: { id: true },
        })
        if (existingPayment) {
            return {
                created: false,
                duplicate: true,
                skipped: true,
                skipReason:
                    'POS collection already allocated by postPosCollection; no secondary open-item clear.',
                journalEntryId: input.journalEntryId,
            }
        }

        const collection = await this.prisma.sdPosCollection.findUnique({
            where: { id: input.collectionId },
            select: {
                id: true,
                companyId: true,
                salesOrderId: true,
                totalAmount: true,
                status: true,
                collectionNumber: true,
            },
        })
        if (!collection) {
            throw new NotFoundException('POS collection not found for AR open-item sync.')
        }
        if (collection.companyId !== input.companyId) {
            throw new BadRequestException(
                'POS collection company does not match the accounting event.',
            )
        }
        if (collection.status === 'CANCELLED') {
            return {
                created: false,
                duplicate: false,
                skipped: true,
                skipReason: 'Cancelled POS collection; AR open item unchanged.',
            }
        }

        const document = await this.prisma.ficoArDocument.findUnique({
            where: { sourceSalesOrderId: collection.salesOrderId },
            include: { openItem: true },
        })
        if (!document?.openItem) {
            return {
                created: false,
                duplicate: false,
                skipped: true,
                skipReason:
                    'No FICO AR open item for this POS sale; nothing to clear.',
            }
        }
        if (document.status === 'REVERSED') {
            throw new BadRequestException(
                'Cannot clear a reversed Accounts Receivable document.',
            )
        }

        const openItem = document.openItem
        if (openItem.status === 'CLEARED') {
            return {
                created: false,
                duplicate: true,
                journalEntryId: document.clearingJournalEntryId ?? document.journalEntryId,
            }
        }

        const collected = money(
            input.collectedAmount ?? collection.totalAmount ?? 0,
        )
        if (!collected.gt(0)) {
            return {
                created: false,
                duplicate: false,
                skipped: true,
                skipReason: 'Collection amount is zero; AR open item unchanged.',
            }
        }

        const nextOpen = Decimal.max(
            money(openItem.openAmount).minus(collected),
            new Decimal(0),
        )
        const cleared = !nextOpen.gt(MONEY_TOLERANCE)
        const nextStatus = cleared ? 'CLEARED' : 'PARTIALLY_CLEARED'

        await this.prisma.$transaction(async (tx) => {
            const arTx = tx as ArTx
            await arTx.ficoArOpenItem.update({
                where: { id: openItem.id },
                data: {
                    openAmount: nextOpen,
                    settledAmount: Decimal.max(
                        money(openItem.originalAmount).minus(nextOpen),
                        new Decimal(0),
                    ),
                    status: nextStatus,
                    clearedAt: cleared ? new Date() : null,
                },
            })
            if (cleared && !document.clearingJournalEntryId) {
                await arTx.ficoArDocument.update({
                    where: { id: document.id },
                    data: { clearingJournalEntryId: input.journalEntryId },
                })
            }
            await arTx.ficoAccountingAuditLog.create({
                data: {
                    companyId: input.companyId,
                    actorId: null,
                    action: 'AR_POS_COLLECTION_CLEAR_REPAIR',
                    entityType: 'FicoArDocument',
                    entityId: document.id,
                    newValues: {
                        collectionId: collection.id,
                        collectionNumber: collection.collectionNumber,
                        collectedAmount: collected.toString(),
                        openAmount: nextOpen.toString(),
                        status: nextStatus,
                        clearingJournalEntryId: cleared
                            ? input.journalEntryId
                            : document.clearingJournalEntryId,
                    },
                },
            })
        })

        return {
            created: true,
            duplicate: false,
            journalEntryId: input.journalEntryId,
        }
    }

    /**
     * Backfill: attach AR open items for open POS receivables that already have
     * a posted pos-revenue journal.
     */
    async backfillPosChargeOpenItems(companyId?: string): Promise<{
        scanned: number
        created: number
        skipped: number
        errors: Array<{ salesOrderId: string; message: string }>
    }> {
        const receivables = await this.prisma.sdPosReceivable.findMany({
            where: {
                ...(companyId ? { companyId } : {}),
                status: { in: ['OPEN'] },
                balance: { gt: 0 },
            },
            select: {
                id: true,
                companyId: true,
                salesOrderId: true,
                balance: true,
            },
        })

        let created = 0
        let skipped = 0
        const errors: Array<{ salesOrderId: string; message: string }> = []

        for (const row of receivables) {
            const journal = await this.prisma.ficoJournalEntry.findUnique({
                where: { idempotencyKey: `pos-revenue:${row.salesOrderId}` },
                select: { id: true, status: true },
            })
            if (!journal || journal.status !== 'POSTED') {
                skipped += 1
                continue
            }
            try {
                const result = await this.registerPosChargeOpenItemFromJournal({
                    companyId: row.companyId,
                    salesOrderId: row.salesOrderId,
                    journalEntryId: journal.id,
                    outstandingBalance: row.balance.toString(),
                })
                if (result.created) created += 1
                else skipped += 1
            } catch (error) {
                errors.push({
                    salesOrderId: row.salesOrderId,
                    message:
                        error instanceof Error ? error.message : String(error),
                })
            }
        }

        return {
            scanned: receivables.length,
            created,
            skipped,
            errors,
        }
    }

    /**
     * POS owns revenue/AR GL for channel POS (and any SO with pos-revenue journal
     * or SdPosReceivable). Skip *invoice* AR posting to avoid dual journals.
     * POS charge open items are attached separately via registerPosChargeOpenItemFromJournal.
     */
    private async shouldSkipPosOwnedOrder(order: {
        id: string
        channel: string | null
    }): Promise<string | null> {
        if (order.channel === 'POS') {
            return 'POS channel owns GL via PosSaleCompleted; invoice AR journal skipped.'
        }
        const [posRevenue, receivable] = await Promise.all([
            this.prisma.mmAccountingEvent.findUnique({
                where: { idempotencyKey: `pos-revenue:${order.id}` },
                select: { id: true, status: true },
            }),
            this.prisma.sdPosReceivable.findFirst({
                where: { salesOrderId: order.id },
                select: { id: true },
            }),
        ])
        if (posRevenue && posRevenue.status !== 'SKIPPED') {
            return 'POS revenue accounting event exists; invoice AR journal skipped.'
        }
        if (receivable) {
            return 'SdPosReceivable exists for sales order; invoice AR journal skipped.'
        }
        return null
    }

    private agingBucket(
        dueOrBaseline: Date,
        asOfDate: Date,
    ): {
        bucket: 'CURRENT' | 'D1_30' | 'D31_60' | 'D61_90' | 'D90_PLUS'
        daysPastDue: number
    } {
        const due = day(dueOrBaseline)
        const asOf = day(asOfDate)
        const daysPastDue = Math.floor((asOf.getTime() - due.getTime()) / 86_400_000)
        if (daysPastDue <= 0) return { bucket: 'CURRENT', daysPastDue: Math.max(0, daysPastDue) }
        if (daysPastDue <= 30) return { bucket: 'D1_30', daysPastDue }
        if (daysPastDue <= 60) return { bucket: 'D31_60', daysPastDue }
        if (daysPastDue <= 90) return { bucket: 'D61_90', daysPastDue }
        return { bucket: 'D90_PLUS', daysPastDue }
    }

    private addDays(value: Date, days: number) {
        const next = new Date(value)
        next.setUTCDate(next.getUTCDate() + days)
        return day(next)
    }

    private async loadCompanyAccounts(companyId: string) {
        const settings = await this.prisma.ficoCompanyAccountingSettings.findFirst({
            where: { companyId, status: 'ACTIVE' },
            select: {
                chartOfAccountsId: true,
                defaultSalesRevenueAccountId: true,
                defaultTaxOutputAccountId: true,
                defaultReceivableAccountId: true,
                defaultCashAccountId: true,
            },
        })
        if (!settings?.chartOfAccountsId) {
            throw new BadRequestException(
                'Company accounting is not active or chart of accounts is missing.',
            )
        }
        return settings
    }


    private transactionKeyForType(transactionType: string): string {
        const map: Record<string, string> = {
            SALES_REVENUE: 'SALES_REVENUE',
            OUTPUT_TAX: 'OUTPUT_TAX',
            ACCOUNTS_RECEIVABLE: 'CUSTOMER_RECON',
            PAYMENT_CLEARING: 'PAYMENT_CLEARING',
        }
        return map[transactionType] ?? transactionType
    }

    private async resolveRuleAccount(
        companyId: string,
        postingDate: Date,
        currency: string,
        transactionType: string,
        side: 'DEBIT' | 'CREDIT',
        fallbackAccountId: string | null,
    ): Promise<string> {
        const transactionKey = this.transactionKeyForType(transactionType)
        try {
            const resolved = await this.accountResolution.resolveDetermination({
                companyId,
                sourceModule: 'SD',
                postingDate,
                currencyCode: currency,
                transactionKey,
                dimensions: {},
            })
            const lines =
                side === 'DEBIT'
                    ? resolved.resolution.debitLines
                    : resolved.resolution.creditLines
            if (lines[0]?.glAccountId) return lines[0].glAccountId
            return resolved.glAccountId
        } catch (error) {
            if (fallbackAccountId) return fallbackAccountId
            const message =
                error instanceof Error
                    ? error.message
                    : `No G/L account could be resolved for AR ${transactionType} (${side}).`
            throw new BadRequestException(message)
        }
    }


    private agingDayMetrics(
        asOfDate: Date,
        dueDate: Date | null | undefined,
        baselineDate: Date | null | undefined,
    ): { overdueDays: number; daysUntilDue: number } {
        const anchorRaw = dueDate ?? baselineDate
        if (!anchorRaw) {
            return { overdueDays: 0, daysUntilDue: 0 }
        }
        const asOf = day(asOfDate)
        const anchor = day(anchorRaw)
        const diffDays = Math.floor(
            (asOf.getTime() - anchor.getTime()) / 86_400_000,
        )
        if (diffDays >= 0) {
            return { overdueDays: diffDays, daysUntilDue: 0 }
        }
        return { overdueDays: 0, daysUntilDue: -diffDays }
    }

    async reconcileToGeneralLedger(companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const accounts = await this.prisma.ficoGlAccount.findMany({
            where: { isReconciliationAccount: true, reconciliationType: 'AR' },
            select: { id: true, accountCode: true, accountName: true },
        })
        const accountIds = accounts.map((a) => a.id)
        if (!accountIds.length) return { companyId, accounts: [], difference: new Decimal(0) }

        const [ledgerRows, items] = await Promise.all([
            this.prisma.ficoJournalEntryLine.groupBy({
                by: ['glAccountId'],
                where: {
                    companyId,
                    glAccountId: { in: accountIds },
                    journalEntry: { status: 'POSTED' },
                },
                _sum: { debitAmount: true, creditAmount: true },
            }),
            this.prisma.ficoArOpenItem.findMany({
                where: {
                    companyId,
                    reconciliationAccountId: { in: accountIds },
                    status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
                },
                select: {
                    reconciliationAccountId: true,
                    direction: true,
                    openAmount: true,
                },
            }),
        ])
        const ledgerMap = new Map(
            ledgerRows.map((row) => [
                row.glAccountId,
                money(row._sum.debitAmount).minus(money(row._sum.creditAmount)),
            ]),
        )
        const subMap = new Map<string, Decimal>()
        for (const item of items) {
            if (!item.reconciliationAccountId) continue
            const signed =
                item.direction === 'DEBIT'
                    ? money(item.openAmount)
                    : money(item.openAmount).negated()
            subMap.set(
                item.reconciliationAccountId,
                (subMap.get(item.reconciliationAccountId) ?? new Decimal(0)).plus(signed),
            )
        }
        const rows = accounts.map((account) => {
            const generalLedgerBalance = ledgerMap.get(account.id) ?? new Decimal(0)
            const subledgerBalance = subMap.get(account.id) ?? new Decimal(0)
            return {
                ...account,
                generalLedgerBalance,
                subledgerBalance,
                difference: generalLedgerBalance.minus(subledgerBalance),
            }
        })
        return {
            companyId,
            accounts: rows,
            difference: rows.reduce((t, r) => t.plus(r.difference), new Decimal(0)),
            reconciled: rows.every((r) => r.difference.abs().lte(MONEY_TOLERANCE)),
        }
    }

    async postCollection(dto: CreateFicoArCollectionDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        return this.postCustomerCollection(dto, user)
    }

    async upsertCustomerCompanyAccount(
        customerId: string,
        dto: import('./dto/fico-accounts-receivable.dto').UpsertCustomerCompanyAccountDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const customer = await this.prisma.sdCustomer.findUnique({
            where: { id: customerId },
            select: { id: true },
        })
        if (!customer) throw new NotFoundException('Customer not found.')
        if (dto.reconciliationAccountId) {
            await this.postingValidation.assertAccountPostable(
                dto.companyId,
                dto.reconciliationAccountId,
                'AUTOMATIC',
                'PHP',
            )
        }
        const data = {
            customerAccountGroup: dto.customerAccountGroup?.trim() || 'STANDARD',
            reconciliationAccountId: dto.reconciliationAccountId ?? null,
            paymentTermsId: dto.paymentTermsId ?? null,
            creditLimit:
                dto.creditLimit === null || dto.creditLimit === undefined
                    ? null
                    : money(dto.creditLimit),
            postingBlocked: dto.postingBlocked === true,
            collectionBlocked: dto.collectionBlocked === true,
            status: dto.status ?? 'ACTIVE',
            updatedBy: user?.id ?? null,
        }
        const previous = await this.prisma.ficoCustomerCompanyAccount.findUnique({
            where: {
                customerId_companyId: { customerId, companyId: dto.companyId },
            },
        })
        const account = await this.prisma.ficoCustomerCompanyAccount.upsert({
            where: {
                customerId_companyId: { customerId, companyId: dto.companyId },
            },
            create: {
                customerId,
                companyId: dto.companyId,
                ...data,
                createdBy: user?.id ?? null,
            },
            update: data,
        })
        if (dto.creditBlocked !== undefined) {
            await this.prisma.ficoArCreditProfile.upsert({
                where: {
                    customerId_companyId: { customerId, companyId: dto.companyId },
                },
                create: {
                    customerId,
                    companyId: dto.companyId,
                    creditBlocked: dto.creditBlocked === true,
                    creditLimit: data.creditLimit ?? new Decimal(0),
                    creditExposure: new Decimal(0),
                    availableCredit: data.creditLimit ?? new Decimal(0),
                    lastRecalculatedAt: new Date(),
                },
                update: {
                    creditBlocked: dto.creditBlocked === true,
                },
            })
        }
        await this.recalculateCreditExposure(dto.companyId, customerId)
        await this.prisma.ficoAccountingAuditLog.create({
            data: {
                companyId: dto.companyId,
                actorId: user?.id ?? null,
                action: previous ? 'AR_CUSTOMER_ACCOUNT_UPDATE' : 'AR_CUSTOMER_ACCOUNT_CREATE',
                entityType: 'FicoCustomerCompanyAccount',
                entityId: account.id,
                previousValues: previous
                    ? {
                          reconciliationAccountId: previous.reconciliationAccountId,
                          paymentTermsId: previous.paymentTermsId,
                          creditLimit: previous.creditLimit?.toString() ?? null,
                          postingBlocked: previous.postingBlocked,
                          collectionBlocked: previous.collectionBlocked,
                          status: previous.status,
                      }
                    : undefined,
                newValues: {
                    reconciliationAccountId: account.reconciliationAccountId,
                    paymentTermsId: account.paymentTermsId,
                    creditLimit: account.creditLimit?.toString() ?? null,
                    postingBlocked: account.postingBlocked,
                    collectionBlocked: account.collectionBlocked,
                    status: account.status,
                    creditBlocked: dto.creditBlocked ?? null,
                },
            },
        })
        return this.getCustomerCompanyAccount(customerId, dto.companyId, user)
    }

    async listCustomerAccounts(
        query: import('./dto/fico-accounts-receivable.dto').FicoArCustomerAccountQueryDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, query.companyId)
        const page = Math.max(1, query.page ?? 1)
        const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 25))
        const asOfDate = day(query.asOfDate ?? new Date())
        const search = query.search?.trim()
        const where: Prisma.SdCustomerWhereInput = {
            AND: [
                ...(search
                    ? [
                          {
                              OR: [
                                  {
                                      customerNumber: {
                                          contains: search,
                                          mode: 'insensitive' as const,
                                      },
                                  },
                                  {
                                      companyName: {
                                          contains: search,
                                          mode: 'insensitive' as const,
                                      },
                                  },
                                  {
                                      contactName: {
                                          contains: search,
                                          mode: 'insensitive' as const,
                                      },
                                  },
                              ],
                          },
                      ]
                    : []),
                ...(query.status === 'ACTIVE' || query.status === 'INACTIVE'
                    ? [
                          {
                              ficoCustomerCompanyAccounts: {
                                  some: {
                                      companyId: query.companyId,
                                      status: query.status,
                                  },
                              },
                          },
                      ]
                    : []),
                {
                    OR: [
                        {
                            ficoCustomerCompanyAccounts: {
                                some: { companyId: query.companyId },
                            },
                        },
                        {
                            ficoArOpenItems: {
                                some: {
                                    companyId: query.companyId,
                                    status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
                                },
                            },
                        },
                        {
                            ficoArCreditProfiles: {
                                some: { companyId: query.companyId },
                            },
                        },
                    ],
                },
            ],
        }
        const [total, customers] = await Promise.all([
            this.prisma.sdCustomer.count({ where }),
            this.prisma.sdCustomer.findMany({
                where,
                orderBy: [{ customerNumber: 'asc' }],
                skip: (page - 1) * pageSize,
                take: pageSize,
                select: {
                    id: true,
                    customerNumber: true,
                    companyName: true,
                    contactName: true,
                    status: true,
                    creditLimit: true,
                    ficoCustomerCompanyAccounts: {
                        where: { companyId: query.companyId },
                        take: 1,
                        include: {
                            reconciliationAccount: {
                                select: {
                                    id: true,
                                    accountCode: true,
                                    accountName: true,
                                },
                            },
                            paymentTerms: {
                                select: { id: true, code: true, name: true },
                            },
                        },
                    },
                    ficoArCreditProfiles: {
                        where: { companyId: query.companyId },
                        take: 1,
                    },
                    ficoArOpenItems: {
                        where: {
                            companyId: query.companyId,
                            status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
                            direction: 'DEBIT',
                        },
                        select: {
                            openAmount: true,
                            dueDate: true,
                        },
                    },
                },
            }),
        ])
        const company = await this.prisma.company.findUnique({
            where: { id: query.companyId },
            select: { id: true, code: true, name: true },
        })
        const rows = customers.map((customer) => {
            const account = customer.ficoCustomerCompanyAccounts[0] ?? null
            const profile = customer.ficoArCreditProfiles[0] ?? null
            let outstanding = new Decimal(0)
            let overdue = new Decimal(0)
            for (const item of customer.ficoArOpenItems) {
                const amount = money(item.openAmount)
                outstanding = outstanding.plus(amount)
                const { overdueDays } = this.agingDayMetrics(
                    asOfDate,
                    item.dueDate,
                    null,
                )
                if (overdueDays > 0) overdue = overdue.plus(amount)
            }
            return {
                customerId: customer.id,
                customerNumber: customer.customerNumber,
                customerName:
                    customer.contactName?.trim() ||
                    customer.companyName?.trim() ||
                    customer.customerNumber,
                companyId: query.companyId,
                company,
                reconciliationAccount: account?.reconciliationAccount ?? null,
                paymentTerms: account?.paymentTerms ?? null,
                creditLimit: money(
                    profile?.creditLimit ??
                        account?.creditLimit ??
                        customer.creditLimit ??
                        0,
                ).toString(),
                creditExposure: money(profile?.creditExposure ?? outstanding).toString(),
                availableCredit: money(
                    profile?.availableCredit ??
                        Decimal.max(
                            money(
                                profile?.creditLimit ??
                                    account?.creditLimit ??
                                    customer.creditLimit ??
                                    0,
                            ).minus(outstanding),
                            new Decimal(0),
                        ),
                ).toString(),
                outstandingReceivables: outstanding.toString(),
                overdueReceivables: overdue.toString(),
                accountStatus: account?.status ?? 'UNCONFIGURED',
                postingBlocked: account?.postingBlocked ?? false,
                collectionBlocked: account?.collectionBlocked ?? false,
                creditBlocked: profile?.creditBlocked ?? false,
            }
        })
        return {
            page,
            pageSize,
            total,
            totalPages: Math.max(1, Math.ceil(total / pageSize)),
            asOfDate: asOfDate.toISOString().slice(0, 10),
            rows,
        }
    }

    async getCustomerCompanyAccount(
        customerId: string,
        companyId: string,
        user: Actor,
    ) {
        await this.access.assertAccess(user, companyId)
        const customer = await this.prisma.sdCustomer.findUnique({
            where: { id: customerId },
            select: {
                id: true,
                customerNumber: true,
                companyName: true,
                contactName: true,
                email: true,
                status: true,
                creditLimit: true,
                customerAccountType: true,
            },
        })
        if (!customer) throw new NotFoundException('Customer not found.')
        const [account, profile, openItems, paymentTermsOptions, reconAccounts] =
            await Promise.all([
                this.prisma.ficoCustomerCompanyAccount.findUnique({
                    where: {
                        customerId_companyId: { customerId, companyId },
                    },
                    include: {
                        reconciliationAccount: {
                            select: {
                                id: true,
                                accountCode: true,
                                accountName: true,
                            },
                        },
                        paymentTerms: {
                            select: { id: true, code: true, name: true },
                        },
                    },
                }),
                this.prisma.ficoArCreditProfile.findUnique({
                    where: {
                        customerId_companyId: { customerId, companyId },
                    },
                }),
                this.prisma.ficoArOpenItem.findMany({
                    where: {
                        companyId,
                        customerId,
                        status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
                    },
                    include: {
                        document: {
                            select: {
                                id: true,
                                documentType: true,
                                referenceNumber: true,
                                journalEntryId: true,
                            },
                        },
                    },
                    orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
                }),
                this.prisma.mmPaymentTerms.findMany({
                    where: { isActive: true, deletedAt: null },
                    select: { id: true, code: true, name: true },
                    orderBy: { code: 'asc' },
                    take: 200,
                }),
                this.prisma.ficoGlAccount.findMany({
                    where: {
                        companyAssignments: { some: { companyId } },
                        status: 'ACTIVE',
                    },
                    select: { id: true, accountCode: true, accountName: true },
                    orderBy: { accountCode: 'asc' },
                    take: 300,
                }),
            ])
        const asOfDate = day(new Date())
        let outstanding = new Decimal(0)
        let overdue = new Decimal(0)
        for (const item of openItems) {
            if (item.direction !== 'DEBIT') continue
            const amount = money(item.openAmount)
            outstanding = outstanding.plus(amount)
            if (
                this.agingDayMetrics(asOfDate, item.dueDate, null).overdueDays > 0
            ) {
                overdue = overdue.plus(amount)
            }
        }
        return {
            customer,
            companyId,
            account: account
                ? {
                      ...account,
                      creditLimit: account.creditLimit?.toString() ?? null,
                  }
                : null,
            creditProfile: profile
                ? {
                      ...profile,
                      creditLimit: money(profile.creditLimit).toString(),
                      creditExposure: money(profile.creditExposure).toString(),
                      availableCredit: money(profile.availableCredit).toString(),
                      overrideLimit: profile.overrideLimit?.toString() ?? null,
                  }
                : null,
            balances: {
                outstandingReceivables: outstanding.toString(),
                overdueReceivables: overdue.toString(),
            },
            openItems: openItems.map((item) => ({
                ...item,
                originalAmount: money(item.originalAmount).toString(),
                openAmount: money(item.openAmount).toString(),
            })),
            reference: {
                paymentTerms: paymentTermsOptions,
                reconciliationAccounts: reconAccounts,
            },
        }
    }

    private async postPosSaleWithReceivable(
        payload: MmAccountingDispatchPayload,
    ): Promise<JournalResult> {
        const sale = payload as MmAccountingDispatchPayload & {
            salesOrderId: string
            orderNumber: string
            outstandingBalance?: string
            advanceAppliedAmount?: string
        }
        const order = await this.prisma.sdSalesOrder.findUnique({
            where: { id: sale.salesOrderId },
            select: {
                customerId: true,
                orderNumber: true,
                totalAmount: true,
                taxAmount: true,
                lines: { select: { taxAmount: true } },
                dueDate: true,
            },
        })
        if (!order?.customerId) {
            throw new BadRequestException('POS sale requires a customer for receivable posting.')
        }
        const outstanding = money(sale.outstandingBalance ?? 0)
        const advanceApplied = money(sale.advanceAppliedAmount ?? 0)
        const saleTotal = money(
            (sale as { totalAmount?: string | number }).totalAmount ??
                order.totalAmount ??
                0,
        )
        if (advanceApplied.lt(0) || advanceApplied.gt(saleTotal)) {
            throw new BadRequestException('Invalid customer advance application amount.')
        }
        const advanceItems = advanceApplied.gt(0)
            ? await this.prisma.ficoArOpenItem.findMany({
                  where: {
                      companyId: payload.companyId,
                      customerId: order.customerId,
                      direction: 'CREDIT',
                      itemType: 'ADVANCE',
                      currencyCode: payload.currencyCode,
                      status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
                      openAmount: { gt: MONEY_TOLERANCE },
                  },
                  orderBy: [{ baselineDate: 'asc' }, { createdAt: 'asc' }],
                  select: {
                      id: true,
                      openAmount: true,
                      reconciliationAccountId: true,
                  },
              })
            : []
        let remainingAdvance = advanceApplied
        const advanceAllocations: Array<{
            openItemId: string
            glAccountId: string
            amount: string
        }> = []
        for (const item of advanceItems) {
            if (!remainingAdvance.gt(0)) break
            if (!item.reconciliationAccountId) {
                throw new BadRequestException(
                    'Customer advance has no reconciliation account and cannot be applied automatically.',
                )
            }
            const amount = Decimal.min(money(item.openAmount), remainingAdvance)
            if (!amount.gt(0)) continue
            advanceAllocations.push({
                openItemId: item.id,
                glAccountId: item.reconciliationAccountId,
                amount: amount.toFixed(4),
            })
            remainingAdvance = remainingAdvance.minus(amount)
        }
        if (remainingAdvance.gt(MONEY_TOLERANCE)) {
            throw new BadRequestException(
                `Customer advance application exceeds the available advance balance by ${remainingAdvance.toFixed(2)}.`,
            )
        }
        const payloadSale = sale as {
            totalAmount?: string | number
            taxAmount?: string | number
        }
        const lineTaxTotal = order.lines.reduce(
            (sum, line) => sum.plus(line.taxAmount ?? 0),
            new Decimal(0),
        )
        const invoiceGross = money(
            order.totalAmount ?? payloadSale.totalAmount ?? 0,
        )
        const headerTax = money(order.taxAmount ?? payloadSale.taxAmount ?? 0)
        const invoiceTax = headerTax.gt(0) ? headerTax : lineTaxTotal
        const invoiceNet = invoiceGross.minus(invoiceTax)
        const postingDate = day(payload.postingDate)
        const flatLines = await this.sdPosting.resolveFlatLines({
            ...payload,
            advanceAppliedAmount: advanceApplied.toFixed(4),
            advanceAllocations,
        })
        const idempotencyKey =
            payload.idempotencyKey ??
            `PosSaleCompleted:${payload.documentType}:${payload.documentId}`

        const reconciliation = await this.resolveCustomerReconciliation({
            companyId: payload.companyId,
            customerId: order.customerId,
            postingDate,
            currencyCode: payload.currencyCode,
        })

        let documentId: string | null = null
        const result = await this.journal.postAutomaticJournal({
            companyId: payload.companyId,
            documentType: 'SD_REVENUE',
            documentDate: postingDate,
            postingDate,
            currencyCode: payload.currencyCode,
            sourceModule: 'SD',
            sourceDocumentType: payload.documentType,
            sourceDocumentId: payload.documentId,
            customerId: order.customerId,
            idempotencyKey,
            sourcePostingKey: idempotencyKey,
            description: `POS sale ${sale.orderNumber}`,
            reference: sale.orderNumber,
            lines: flatLines.map((line) => ({
                glAccountId: line.glAccountId,
                debit: line.debit,
                credit: line.credit,
                description: line.description,
            })),
            metadata: { arSubledger: true, salesOrderId: sale.salesOrderId },
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            subledgerPosting: 'AR',
            afterPersist: async (tx, journalEntry) => {
                const dueDate = day(order.dueDate ?? this.addDays(postingDate, 30))
                const document = await tx.ficoArDocument.create({
                    data: {
                        companyId: payload.companyId,
                        customerId: order.customerId,
                        journalEntryId: journalEntry.id,
                        sourceSalesOrderId: sale.salesOrderId,
                        documentType: 'INVOICE',
                        status: 'POSTED',
                        referenceNumber: sale.orderNumber,
                        documentDate: postingDate,
                        postingDate,
                        baselineDate: postingDate,
                        dueDate,
                        currencyCode: payload.currencyCode,
                        netAmount: invoiceNet,
                        taxAmount: invoiceTax,
                        grossAmount: invoiceGross,
                        // The invoice total remains available as grossAmount;
                        // AR only represents the unpaid portion after a POS
                        // down payment or partial payment.
                        receivableAmount: outstanding,
                        reconciliationAccountId: reconciliation.glAccountId,
                        reconciliationAccountCode: reconciliation.accountCode,
                    },
                })
                documentId = document.id
                await tx.ficoArOpenItem.create({
                    data: {
                        companyId: payload.companyId,
                        customerId: order.customerId,
                        documentId: document.id,
                        reconciliationAccountId: reconciliation.glAccountId,
                        itemType: 'INVOICE',
                        direction: 'DEBIT',
                        originalAmount: outstanding,
                        openAmount: outstanding,
                        currencyCode: payload.currencyCode,
                        baselineDate: postingDate,
                        dueDate,
                        status: outstanding.gt(MONEY_TOLERANCE)
                            ? 'OPEN'
                            : 'CLEARED',
                        clearedAt: outstanding.gt(MONEY_TOLERANCE)
                            ? null
                            : postingDate,
                    },
                })
                for (const allocation of advanceAllocations) {
                    await tx.$queryRaw`
                        SELECT id FROM fico_ar_open_items
                        WHERE id = ${allocation.openItemId}
                        FOR UPDATE
                    `
                    const advance = await tx.ficoArOpenItem.findUnique({
                        where: { id: allocation.openItemId },
                    })
                    if (
                        !advance ||
                        advance.direction !== 'CREDIT' ||
                        !['OPEN', 'PARTIALLY_CLEARED'].includes(advance.status)
                    ) {
                        throw new BadRequestException(
                            'Customer advance is no longer available for application.',
                        )
                    }
                    const applied = money(allocation.amount)
                    const nextOpen = money(advance.openAmount).minus(applied)
                    if (nextOpen.lt(new Decimal(0))) {
                        throw new BadRequestException(
                            'Customer advance application exceeds its open balance.',
                        )
                    }
                    await tx.ficoArOpenItem.update({
                        where: { id: advance.id },
                        data: {
                            settledAmount: money(advance.originalAmount).minus(nextOpen),
                            openAmount: nextOpen,
                            status: nextOpen.lte(MONEY_TOLERANCE)
                                ? 'CLEARED'
                                : 'PARTIALLY_CLEARED',
                            clearedAt: nextOpen.lte(MONEY_TOLERANCE)
                                ? postingDate
                                : null,
                        },
                    })
                }
            },
        })
        if (documentId) {
            await this.recalculateCreditExposure(payload.companyId, order.customerId)
        }
        return {
            created: result.created,
            duplicate: result.duplicate,
            journalEntryId: result.journalEntryId,
            documentNumber: result.documentNumber,
        }
    }

    private async postPosCollection(
        payload: MmAccountingDispatchPayload,
    ): Promise<JournalResult> {
        const data = payload as MmAccountingDispatchPayload & {
            customerId?: string
            collectedAmount: string
            salesOrderId: string
            collectionNumber: string
            orderNumber: string
            tenders?: Array<{ method: string; amount: string }>
        }
        let customerId = data.customerId
        if (!customerId) {
            const order = await this.prisma.sdSalesOrder.findUnique({
                where: { id: data.salesOrderId },
                select: { customerId: true },
            })
            customerId = order?.customerId ?? undefined
        }
        if (!customerId) {
            throw new BadRequestException('POS collection requires a customer id.')
        }
        const collected = money(data.collectedAmount)
        const postingDate = day(payload.postingDate)
        const flatLines = await this.sdPosting.resolveFlatLines(payload)
        const idempotencyKey =
            payload.idempotencyKey ?? `PosCollection:${data.collectionNumber}`

        const openItems = await this.prisma.ficoArOpenItem.findMany({
                where: {
                companyId: payload.companyId,
                customerId,
                status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
                direction: 'DEBIT',
                document: { sourceSalesOrderId: data.salesOrderId },
            },
            orderBy: { dueDate: 'asc' },
        })
        let remaining = collected
        const allocations: Array<{ openItemId: string; amount: Decimal }> = []
        for (const item of openItems) {
            if (!remaining.gt(0)) break
            const apply = Decimal.min(money(item.openAmount), remaining)
            if (apply.gt(0)) {
                allocations.push({ openItemId: item.id, amount: apply })
                remaining = remaining.minus(apply)
            }
        }
        if (remaining.gt(MONEY_TOLERANCE)) {
            throw new BadRequestException(
                `POS collection ${data.collectionNumber} has no matching posted POS receivable for ${remaining.toFixed(2)}. The collection was not posted; retry after the sale AR event is processed.`,
            )
        }

        let paymentId: string | null = null
        const result = await this.journal.postAutomaticJournal({
            companyId: payload.companyId,
            documentType: 'SD_COLLECTION',
            documentDate: postingDate,
            postingDate,
            currencyCode: payload.currencyCode,
            sourceModule: 'SD',
            sourceDocumentType: payload.documentType,
            sourceDocumentId: payload.documentId,
            customerId,
            idempotencyKey,
            sourcePostingKey: idempotencyKey,
            description: `Collection ${data.collectionNumber}`,
            reference: data.orderNumber,
            lines: flatLines.map((line) => ({
                glAccountId: line.glAccountId,
                debit: line.debit,
                credit: line.credit,
                description: line.description,
            })),
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            subledgerPosting: 'AR',
            afterPersist: async (tx, journalEntry) => {
                for (const allocation of allocations) {
                    await tx.$queryRaw`
                        SELECT id FROM fico_ar_open_items
                        WHERE id = ${allocation.openItemId}
                        FOR UPDATE
                    `
                }
                const lockedItems = allocations.length
                    ? await tx.ficoArOpenItem.findMany({
                          where: { id: { in: allocations.map((a) => a.openItemId) } },
                          include: { document: true },
                      })
                    : []
                let liveRemaining = collected
                const liveAllocations: Array<{ openItemId: string; amount: Decimal }> = []
                for (const item of lockedItems) {
                    if (!['OPEN', 'PARTIALLY_CLEARED'].includes(item.status)) {
                        throw new BadRequestException(
                            'POS collection target open item is not available for allocation.',
                        )
                    }
                    if (item.direction !== 'DEBIT') {
                        throw new BadRequestException(
                            'POS collections allocate only to customer receivable (DEBIT) open items.',
                        )
                    }
                    if (!liveRemaining.gt(0)) break
                    const apply = Decimal.min(money(item.openAmount), liveRemaining)
                    if (!apply.gt(0)) continue
                    if (apply.gt(money(item.openAmount).plus(MONEY_TOLERANCE))) {
                        throw new BadRequestException(
                            'POS collection allocation exceeds remaining open-item balance.',
                        )
                    }
                    liveAllocations.push({ openItemId: item.id, amount: apply })
                    liveRemaining = liveRemaining.minus(apply)
                }

                const payment = await tx.ficoArPayment.create({
                    data: {
                        companyId: payload.companyId,
                        customerId,
                        journalEntryId: journalEntry.id,
                        paymentNumber: `RCV-${journalEntry.documentNumber ?? journalEntry.id}`,
                        idempotencyKey,
                        paymentDate: postingDate,
                        postingDate,
                        currencyCode: payload.currencyCode,
                        totalAmount: collected,
                        cashAmount: collected,
                        allocatedAmount: collected.minus(liveRemaining),
                        unallocatedAmount: liveRemaining,
                        status: 'POSTED',
                    },
                })
                paymentId = payment.id
                for (const allocation of liveAllocations) {
                    const openItem = lockedItems.find((i) => i.id === allocation.openItemId)!
                    await tx.ficoArPaymentAllocation.create({
                        data: {
                            paymentId: payment.id,
                            openItemId: openItem.id,
                            amount: allocation.amount,
                            status: 'CLEARED',
                        },
                    })
                    const synced = await this.syncOpenItemBalanceFromSettlements(tx, {
                        openItemId: openItem.id,
                        originalAmount: openItem.originalAmount,
                        clearingDate: postingDate,
                    })
                    if (synced.status === 'CLEARED' && openItem.documentId) {
                        await tx.ficoArDocument.update({
                            where: { id: openItem.documentId },
                            data: { clearingJournalEntryId: journalEntry.id },
                        })
                    }
                }
                if (liveRemaining.gt(MONEY_TOLERANCE)) {
                    // A POS collection must clear the specific POS sale AR
                    // item. Creating an unapplied receipt here would hide a
                    // broken SD/FICO relationship and leave the POS balance
                    // looking settled while FICO still has open AR.
                    throw new BadRequestException(
                        `POS collection ${data.collectionNumber} could not allocate its full amount. The journal was rolled back; retry after AR reconciliation.`,
                    )
                }
            },
        })
        if (paymentId) {
            await this.recalculateCreditExposure(payload.companyId, customerId)
        }
        return {
            created: result.created,
            duplicate: result.duplicate,
            journalEntryId: result.journalEntryId,
            documentNumber: result.documentNumber,
        }
    }

    private async postSdInvoiceCollection(
        payload: MmAccountingDispatchPayload,
    ): Promise<JournalResult> {
        const data = payload as MmAccountingDispatchPayload & {
            salesInvoiceId: string
            customerId: string
            collectedAmount: string
            invoiceNumber: string
            salesOrderId: string
        }
        const collected = money(data.collectedAmount)
        const postingDate = day(payload.postingDate)
        const flatLines = await this.sdPosting.resolveFlatLines(payload)
        const idempotencyKey =
            payload.idempotencyKey ?? `SdCustomerCollection:${data.salesInvoiceId}`

        const openItems = await this.prisma.ficoArOpenItem.findMany({
            where: {
                companyId: payload.companyId,
                customerId: data.customerId,
                status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
                direction: 'DEBIT',
                document: { sourceSalesInvoiceId: data.salesInvoiceId },
            },
            orderBy: { dueDate: 'asc' },
        })
        let remaining = collected
        const allocations: Array<{ openItemId: string; amount: Decimal }> = []
        for (const item of openItems) {
            if (!remaining.gt(0)) break
            const apply = Decimal.min(money(item.openAmount), remaining)
            if (apply.gt(0)) {
                allocations.push({ openItemId: item.id, amount: apply })
                remaining = remaining.minus(apply)
            }
        }

        const result = await this.journal.postAutomaticJournal({
            companyId: payload.companyId,
            documentType: 'SD_COLLECTION',
            documentDate: postingDate,
            postingDate,
            currencyCode: payload.currencyCode,
            sourceModule: 'SD',
            sourceDocumentType: payload.documentType,
            sourceDocumentId: payload.documentId,
            customerId: data.customerId,
            idempotencyKey,
            sourcePostingKey: idempotencyKey,
            description: `Invoice payment ${data.invoiceNumber}`,
            reference: data.invoiceNumber,
            lines: flatLines.map((line) => ({
                glAccountId: line.glAccountId,
                debit: line.debit,
                credit: line.credit,
                description: line.description,
            })),
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            subledgerPosting: 'AR',
            afterPersist: async (tx, journalEntry) => {
                const payment = await tx.ficoArPayment.create({
                    data: {
                        companyId: payload.companyId,
                        customerId: data.customerId,
                        journalEntryId: journalEntry.id,
                        paymentNumber: `RCV-${journalEntry.documentNumber ?? journalEntry.id}`,
                        idempotencyKey,
                        paymentDate: postingDate,
                        postingDate,
                        currencyCode: payload.currencyCode,
                        totalAmount: collected,
                        cashAmount: collected,
                        allocatedAmount: collected.minus(remaining),
                        unallocatedAmount: remaining,
                        status: 'POSTED',
                    },
                })
                for (const allocation of allocations) {
                    const openItem = openItems.find((i) => i.id === allocation.openItemId)!
                    const next = money(openItem.openAmount).minus(allocation.amount)
                    await tx.ficoArPaymentAllocation.create({
                        data: {
                            paymentId: payment.id,
                            openItemId: openItem.id,
                            amount: allocation.amount,
                            status: 'CLEARED',
                        },
                    })
                    await tx.ficoArOpenItem.update({
                        where: { id: openItem.id },
                        data: {
                            openAmount: next,
                            status: next.eq(0) ? 'CLEARED' : 'PARTIALLY_CLEARED',
                            clearedAt: next.eq(0) ? postingDate : null,
                        },
                    })
                }
            },
        })
        await this.recalculateCreditExposure(payload.companyId, data.customerId)
        return {
            created: result.created,
            duplicate: result.duplicate,
            journalEntryId: result.journalEntryId,
            documentNumber: result.documentNumber,
        }
    }

    private async postPosCustomerDeposit(
        payload: MmAccountingDispatchPayload,
    ): Promise<JournalResult> {
        const data = payload as MmAccountingDispatchPayload & {
            depositAmount: string
            reference: string
            customerId: string
            depositId: string
        }
        const amount = money(data.depositAmount)
        const postingDate = day(payload.postingDate)
        const flatLines = await this.sdPosting.resolveFlatLines(payload)
        const idempotencyKey =
            payload.idempotencyKey ?? `PosCustomerDeposit:${data.depositId}`
        const advance = await this.resolveRuleLine({
            companyId: payload.companyId,
            postingDate,
            currencyCode: payload.currencyCode,
            key: 'CUSTOMER_ADVANCE',
            side: 'CREDIT',
        })

        const result = await this.journal.postAutomaticJournal({
            companyId: payload.companyId,
            documentType: 'AR_ADVANCE',
            documentDate: postingDate,
            postingDate,
            currencyCode: payload.currencyCode,
            sourceModule: 'SD',
            sourceDocumentType: payload.documentType,
            sourceDocumentId: payload.documentId,
            customerId: data.customerId,
            idempotencyKey,
            sourcePostingKey: idempotencyKey,
            description: `Customer deposit ${data.reference}`,
            reference: data.reference,
            lines: flatLines.map((line) => ({
                glAccountId: line.glAccountId,
                debit: line.debit,
                credit: line.credit,
                description: line.description,
            })),
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            subledgerPosting: 'AR',
            afterPersist: async (tx, journalEntry) => {
                const document = await tx.ficoArDocument.create({
                    data: {
                        companyId: payload.companyId,
                        customerId: data.customerId,
                        journalEntryId: journalEntry.id,
                        documentType: 'ADVANCE',
                        status: 'POSTED',
                        referenceNumber: data.reference,
                        documentDate: postingDate,
                        postingDate,
                        baselineDate: postingDate,
                        currencyCode: payload.currencyCode,
                        netAmount: amount,
                        taxAmount: new Decimal(0),
                        grossAmount: amount,
                        receivableAmount: amount,
                        reconciliationAccountId: advance.glAccountId,
                        reconciliationAccountCode: advance.accountCode,
                    },
                })
                await tx.ficoArOpenItem.create({
                    data: {
                        companyId: payload.companyId,
                        customerId: data.customerId,
                        documentId: document.id,
                        reconciliationAccountId: advance.glAccountId,
                        itemType: 'ADVANCE',
                        direction: 'CREDIT',
                        originalAmount: amount,
                        openAmount: amount,
                        currencyCode: payload.currencyCode,
                        baselineDate: postingDate,
                        status: 'OPEN',
                    },
                })
            },
        })
        await this.recalculateCreditExposure(payload.companyId, data.customerId)
        return {
            created: result.created,
            duplicate: result.duplicate,
            journalEntryId: result.journalEntryId,
            documentNumber: result.documentNumber,
        }
    }

    private async postSalesReturnCreditMemo(
        payload: MmAccountingDispatchPayload,
    ): Promise<JournalResult> {
        const data = payload as MmAccountingDispatchPayload & {
            salesReturnId: string
            returnNumber: string
            customerId: string
            creditAmount: string
            salesOrderId: string
        }
        const amount = money(data.creditAmount)
        if (!amount.gt(0)) {
            return { created: false, duplicate: false }
        }
        const existing = await this.prisma.ficoArDocument.findFirst({
            where: {
                companyId: payload.companyId,
                referenceNumber: data.returnNumber,
                documentType: 'CREDIT_MEMO',
            },
        })
        if (existing?.journalEntryId) {
            return {
                created: false,
                duplicate: true,
                journalEntryId: existing.journalEntryId,
            }
        }
        const postingDate = day(payload.postingDate)
        const flatLines = await this.sdPosting.resolveFlatLines(payload)
        const idempotencyKey =
            payload.idempotencyKey ?? `SdSalesReturnCreditMemo:${data.salesReturnId}`
        const reconciliation = await this.resolveCustomerReconciliation({
            companyId: payload.companyId,
            customerId: data.customerId,
            postingDate,
            currencyCode: payload.currencyCode,
        })

        const result = await this.journal.postAutomaticJournal({
            companyId: payload.companyId,
            documentType: 'AR_CREDIT_MEMO',
            documentDate: postingDate,
            postingDate,
            currencyCode: payload.currencyCode,
            sourceModule: 'SD',
            sourceDocumentType: 'SALES_RETURN',
            sourceDocumentId: data.salesReturnId,
            customerId: data.customerId,
            idempotencyKey,
            sourcePostingKey: idempotencyKey,
            description: `Sales return credit ${data.returnNumber}`,
            reference: data.returnNumber,
            lines: flatLines.map((line) => ({
                glAccountId: line.glAccountId,
                debit: line.debit,
                credit: line.credit,
                description: line.description,
            })),
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            subledgerPosting: 'AR',
            afterPersist: async (tx, journalEntry) => {
                const document = await tx.ficoArDocument.create({
                    data: {
                        companyId: payload.companyId,
                        customerId: data.customerId,
                        sourceSalesOrderId: data.salesOrderId,
                        journalEntryId: journalEntry.id,
                        documentType: 'CREDIT_MEMO',
                        status: 'POSTED',
                        referenceNumber: data.returnNumber,
                        documentDate: postingDate,
                        postingDate,
                        baselineDate: postingDate,
                        currencyCode: payload.currencyCode,
                        netAmount: amount,
                        taxAmount: new Decimal(0),
                        grossAmount: amount,
                        receivableAmount: amount,
                        reconciliationAccountId: reconciliation.glAccountId,
                        reconciliationAccountCode: reconciliation.accountCode,
                    },
                })
                await tx.ficoArOpenItem.create({
                    data: {
                        companyId: payload.companyId,
                        customerId: data.customerId,
                        documentId: document.id,
                        reconciliationAccountId: reconciliation.glAccountId,
                        itemType: 'CREDIT_MEMO',
                        direction: 'CREDIT',
                        originalAmount: amount,
                        openAmount: amount,
                        currencyCode: payload.currencyCode,
                        baselineDate: postingDate,
                        status: 'OPEN',
                    },
                })
            },
        })
        await this.recalculateCreditExposure(payload.companyId, data.customerId)
        return {
            created: result.created,
            duplicate: result.duplicate,
            journalEntryId: result.journalEntryId,
            documentNumber: result.documentNumber,
        }
    }

    private async postSdSalesInvoice(
        payload: MmAccountingDispatchPayload,
    ): Promise<JournalResult> {
        const invoice = await this.prisma.sdSalesInvoice.findUnique({
            where: { id: payload.documentId },
            include: {
                lines: { orderBy: { lineNumber: 'asc' } },
                salesOrder: { select: { customerId: true, orderNumber: true } },
            },
        })
        if (!invoice?.salesOrder.customerId) {
            throw new NotFoundException('Sales invoice or customer not found.')
        }
        const existing = await this.prisma.ficoArDocument.findUnique({
            where: { sourceSalesInvoiceId: invoice.id },
        })
        if (existing) {
            return {
                created: false,
                duplicate: true,
                journalEntryId: existing.journalEntryId,
            }
        }
        const postingDate = day(payload.postingDate)
        const receivable = money(invoice.totalAmount)
        const customerId = invoice.salesOrder.customerId
        const orderTax = await this.prisma.sdSalesOrder.findUnique({
            where: { id: invoice.salesOrderId },
            select: { lines: { select: { taxAmount: true } } },
        })
        const totalVat =
            orderTax?.lines.reduce(
                (sum, line) => sum.plus(money(line.taxAmount)),
                new Decimal(0),
            ) ?? new Decimal(0)
        const netRevenue = receivable.minus(totalVat)
        const reconciliation = await this.resolveCustomerReconciliation({
            companyId: invoice.companyId,
            customerId,
            postingDate,
            currencyCode: invoice.currency,
        })
        const revenue = await this.resolveRuleLine({
            companyId: invoice.companyId,
            postingDate,
            currencyCode: invoice.currency,
            key: 'SALES_REVENUE',
            side: 'CREDIT',
        })
        const lines = [
            {
                glAccountId: reconciliation.glAccountId,
                debit: receivable,
                credit: new Decimal(0),
                description: 'Customer receivable',
            },
            {
                glAccountId: revenue.glAccountId,
                debit: new Decimal(0),
                credit: netRevenue,
                description: `Revenue · ${invoice.invoiceNumber}`,
            },
        ]
        if (totalVat.gt(0)) {
            const tax = await this.resolveRuleLine({
                companyId: invoice.companyId,
                postingDate,
                currencyCode: invoice.currency,
                key: 'OUTPUT_TAX',
                side: 'CREDIT',
            })
            lines.push({
                glAccountId: tax.glAccountId,
                debit: new Decimal(0),
                credit: totalVat,
                description: `Output tax · ${invoice.invoiceNumber}`,
            })
        }
        const idempotencyKey =
            payload.idempotencyKey ?? `SdSalesInvoicePosted:${invoice.id}`
        const dueDate = this.addDays(postingDate, 30)

        const journalResult = await this.journal.postAutomaticJournal({
            companyId: invoice.companyId,
            documentType: 'CUSTOMER_INVOICE',
            documentDate: postingDate,
            postingDate,
            currencyCode: invoice.currency,
            sourceModule: 'SD',
            sourceDocumentType: 'SALES_INVOICE',
            sourceDocumentId: invoice.id,
            customerId,
            idempotencyKey,
            sourcePostingKey: idempotencyKey,
            description: `Customer invoice ${invoice.invoiceNumber}`,
            reference: invoice.invoiceNumber,
            lines,
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            subledgerPosting: 'AR',
            afterPersist: async (tx, journalEntry) => {
                const document = await tx.ficoArDocument.create({
                    data: {
                        companyId: invoice.companyId,
                        customerId,
                        sourceSalesInvoiceId: invoice.id,
                        sourceSalesOrderId: invoice.salesOrderId,
                        journalEntryId: journalEntry.id,
                        documentType: 'INVOICE',
                        status: 'POSTED',
                        referenceNumber: invoice.invoiceNumber,
                        documentDate: postingDate,
                        postingDate,
                        baselineDate: postingDate,
                        dueDate,
                        currencyCode: invoice.currency,
                        netAmount: netRevenue,
                        taxAmount: totalVat,
                        grossAmount: receivable,
                        receivableAmount: receivable,
                        reconciliationAccountId: reconciliation.glAccountId,
                        reconciliationAccountCode: reconciliation.accountCode,
                        lines: {
                            create: invoice.lines.map((line) => ({
                                lineNumber: line.lineNumber,
                                description: line.description,
                                quantity: line.quantity,
                                unitPrice: line.unitPrice,
                                netAmount: line.lineTotal,
                                taxAmount: new Decimal(0),
                                lineTotal: line.lineTotal,
                                sourceSalesInvoiceLineId: line.id,
                            })),
                        },
                    },
                })
                await tx.ficoArOpenItem.create({
                    data: {
                        companyId: invoice.companyId,
                        customerId,
                        documentId: document.id,
                        reconciliationAccountId: reconciliation.glAccountId,
                        itemType: 'INVOICE',
                        direction: 'DEBIT',
                        originalAmount: receivable,
                        openAmount: receivable,
                        currencyCode: invoice.currency,
                        baselineDate: postingDate,
                        dueDate,
                        status: 'OPEN',
                    },
                })
            },
        })
        await this.recalculateCreditExposure(invoice.companyId, customerId)
        return {
            created: journalResult.created,
            duplicate: journalResult.duplicate,
            journalEntryId: journalResult.journalEntryId,
            documentNumber: journalResult.documentNumber,
        }
    }

    /**
     * Posts a marketplace payout as an AR receipt and allocates the gross
     * receivable across one or more marketplace AR open items. The caller
     * supplies the complete balanced journal (bank + deductions vs AR), while
     * this service remains the owner of payment allocation and open-item state.
     */
    async postMarketplaceSettlementCollection(
        input: MarketplaceSettlementCollectionInput,
    ) {
        const totalAmount = money(input.totalAmount)
        const cashAmount = money(input.cashAmount ?? totalAmount)
        if (cashAmount.lt(0) || cashAmount.minus(totalAmount).gt(MONEY_TOLERANCE)) {
            throw new BadRequestException('Marketplace cash payout must be between zero and the gross receivable cleared.')
        }
        const allocationTotals = new Map<string, Decimal>()
        for (const allocation of input.allocations) {
            const amount = money(allocation.amount)
            allocationTotals.set(
                allocation.openItemId,
                (allocationTotals.get(allocation.openItemId) ?? new Decimal(0)).plus(amount),
            )
        }
        const allocations = [...allocationTotals.entries()].map(([openItemId, amount]) => ({
            openItemId,
            amount,
        }))
        const allocatedTotal = allocations.reduce(
            (sum, allocation) => sum.plus(allocation.amount),
            new Decimal(0),
        )
        if (!totalAmount.gt(0) || allocatedTotal.minus(totalAmount).abs().gt(MONEY_TOLERANCE)) {
            throw new BadRequestException(
                'Marketplace settlement receipt must allocate exactly the gross receivable amount.',
            )
        }
        if (!input.lines.length) {
            throw new BadRequestException('Marketplace settlement journal lines are required.')
        }

        const existing = await this.prisma.ficoArPayment.findUnique({
            where: { idempotencyKey: input.idempotencyKey },
            select: {
                id: true,
                paymentNumber: true,
                journalEntryId: true,
                allocatedAmount: true,
                unallocatedAmount: true,
            },
        })
        if (existing) {
            if (input.attachment?.contentBase64) {
                const attached = await this.prisma.ficoArPaymentAttachment.findFirst({
                    where: { paymentId: existing.id, fileName: input.attachment.fileName, deletedAt: null },
                    select: { id: true },
                })
                if (!attached) {
                    await this.paymentAttachments.saveAttachment(
                        existing.id,
                        input.attachment,
                        input.userId ?? null,
                    )
                }
            }
            return {
                ...existing,
                allocatedAmount: money(existing.allocatedAmount).toString(),
                unallocatedAmount: money(existing.unallocatedAmount).toString(),
                duplicate: true,
                created: false,
            }
        }

        let paymentId: string | null = null
        let paymentNumber: string | null = null
        const journalResult = await this.journal.postAutomaticJournal({
            companyId: input.companyId,
            documentType: 'SD_MARKETPLACE_SETTLEMENT',
            documentDate: input.paymentDate,
            postingDate: input.postingDate,
            currencyCode: input.currencyCode,
            sourceModule: 'AR',
            sourceDocumentType: 'SD_MARKETPLACE_SETTLEMENT',
            sourceDocumentId: input.settlementId,
            customerId: input.customerId,
            idempotencyKey: input.idempotencyKey,
            sourcePostingKey: input.idempotencyKey,
            description:
                input.remarks?.trim() ||
                `Marketplace settlement receipt${input.paymentReference ? ` ${input.paymentReference}` : ''}`,
            reference: input.paymentReference ?? null,
            lines: input.lines,
            metadata: {
                ...input.metadata,
                marketplaceSettlementId: input.settlementId,
                grossReceivableAmount: totalAmount.toString(),
            },
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            actorUserId: input.userId ?? null,
            subledgerPosting: 'AR',
            afterPersist: async (tx, journal) => {
                const openItemIds = [...new Set(allocations.map((a) => a.openItemId))]
                const lockedItems = await this.lockAndLoadOpenItemIds(tx, openItemIds)
                for (const allocation of allocations) {
                    const item = lockedItems.find((row) => row.id === allocation.openItemId)
                    if (!item) throw new BadRequestException('Marketplace AR open item not found.')
                    if (item.companyId !== input.companyId || item.customerId !== input.customerId) {
                        throw new BadRequestException(
                            'Marketplace settlement allocations must stay within company and marketplace customer.',
                        )
                    }
                    if (item.itemType !== 'MARKETPLACE_RECEIVABLE') {
                        throw new BadRequestException(
                            'Marketplace payout allocations can only clear marketplace receivable open items.',
                        )
                    }
                    if (item.direction !== 'DEBIT' || !['OPEN', 'PARTIALLY_CLEARED'].includes(item.status)) {
                        throw new BadRequestException(
                            'Marketplace settlement target is not an open receivable item.',
                        )
                    }
                    if (allocation.amount.lte(0)) {
                        throw new BadRequestException(
                            'Marketplace settlement allocations must be greater than zero.',
                        )
                    }
                    if (allocation.amount.minus(money(item.openAmount)).gt(MONEY_TOLERANCE)) {
                        throw new BadRequestException(
                            'Payout and deductions cannot clear more than the open marketplace receivable after fees already recognized at confirmation.',
                        )
                    }
                }

                const payment = await tx.ficoArPayment.create({
                    data: {
                        companyId: input.companyId,
                        customerId: input.customerId,
                        journalEntryId: journal.id,
                        paymentNumber: `MPS-${journal.documentNumber ?? journal.id}`,
                        idempotencyKey: input.idempotencyKey,
                        paymentDate: input.paymentDate,
                        postingDate: input.postingDate,
                        currencyCode: input.currencyCode,
                        totalAmount,
                        cashAmount,
                        allocatedAmount: allocatedTotal,
                        unallocatedAmount: new Decimal(0),
                        paymentMethodCode: 'MARKETPLACE_SETTLEMENT',
                        treasuryAccountId: input.treasuryAccountId ?? null,
                        paymentReference: input.paymentReference ?? null,
                        remarks: input.remarks?.trim() || null,
                        status: 'POSTED',
                        createdBy: input.userId ?? null,
                    },
                })
                paymentId = payment.id
                paymentNumber = payment.paymentNumber
                for (const allocation of allocations) {
                    const item = lockedItems.find((row) => row.id === allocation.openItemId)!
                    await tx.ficoArPaymentAllocation.create({
                        data: {
                            paymentId: payment.id,
                            openItemId: item.id,
                            amount: allocation.amount,
                            status: 'CLEARED',
                        },
                    })
                    await this.syncOpenItemBalanceFromSettlements(tx, {
                        openItemId: item.id,
                        originalAmount: item.originalAmount,
                        clearingDate: input.paymentDate,
                    })
                }
                await tx.ficoAccountingAuditLog.create({
                    data: {
                        companyId: input.companyId,
                        actorId: input.userId ?? null,
                        action: 'AR_MARKETPLACE_SETTLEMENT_POST',
                        entityType: 'FicoArPayment',
                        entityId: payment.id,
                        newValues: {
                            settlementId: input.settlementId,
                            journalEntryId: journal.id,
                            totalAmount: totalAmount.toString(),
                            allocationCount: allocations.length,
                        },
                    },
                })
                await input.afterPersist?.(tx, journal, { id: payment.id })
            },
        })

        if (journalResult.duplicate) {
            const duplicate = await this.prisma.ficoArPayment.findUnique({
                where: { idempotencyKey: input.idempotencyKey },
                select: {
                    id: true,
                    paymentNumber: true,
                    journalEntryId: true,
                    allocatedAmount: true,
                    unallocatedAmount: true,
                },
            })
            if (duplicate) {
                return {
                    ...duplicate,
                    allocatedAmount: money(duplicate.allocatedAmount).toString(),
                    unallocatedAmount: money(duplicate.unallocatedAmount).toString(),
                    duplicate: true,
                    created: false,
                }
            }
        }
        if (paymentId && input.attachment?.contentBase64) {
            await this.paymentAttachments.saveAttachment(
                paymentId,
                input.attachment,
                input.userId ?? null,
            )
        }
        await this.recalculateCreditExposure(input.companyId, input.customerId)
        return {
            id: paymentId,
            paymentNumber,
            journalEntryId: journalResult.journalEntryId,
            allocatedAmount: allocatedTotal.toString(),
            unallocatedAmount: '0',
            duplicate: false,
            created: true,
        }
    }

    private async postCustomerCollection(dto: CreateFicoArCollectionDto, user: Actor) {
        const collectionDate = day(dto.paymentDate)
        const postingDate = day(dto.postingDate ?? dto.paymentDate)
        const totalAmount = money(dto.totalAmount)
        const allocations = (dto.allocations ?? []).map((a) => ({
            openItemId: a.openItemId,
            amount: money(a.amount),
        }))
        const allocatedTotal = allocations.reduce((s, a) => s.plus(a.amount), new Decimal(0))
        if (!totalAmount.gt(0)) {
            throw new BadRequestException('Collection amount must be greater than zero.')
        }
        if (allocations.some((allocation) => !allocation.amount.gt(0))) {
            throw new BadRequestException('Collection allocations must be greater than zero.')
        }
        // A regular collection may be left partly unapplied, but it can never
        // clear more AR than cash actually received. Marketplace settlements
        // use postMarketplaceSettlementCollection, which validates the gross
        // receivable against net cash plus confirmed deductions instead.
        if (allocatedTotal.gt(totalAmount)) {
            throw new BadRequestException('Collection allocations exceed the total amount.')
        }
        if (allocations.length) {
            const marketplaceItems = await this.prisma.ficoArOpenItem.findMany({
                where: {
                    id: { in: allocations.map((allocation) => allocation.openItemId) },
                    companyId: dto.companyId,
                    customerId: dto.customerId,
                    itemType: 'MARKETPLACE_RECEIVABLE',
                    direction: 'DEBIT',
                    status: { in: [...OPEN_STATUSES] },
                },
                select: { id: true },
            })
            if (marketplaceItems.length) {
                throw new BadRequestException(
                    'Marketplace receivables can only be cleared through Record Marketplace Payout. Confirm the actual payout and deductions there; ordinary customer collections cannot clear marketplace AR.',
                )
            }
        }
        const unallocated = totalAmount.minus(allocatedTotal)
        const idempotencyKey = dto.idempotencyKey?.trim()
            ? `AR_COLLECTION:${dto.companyId}:${dto.idempotencyKey.trim()}`
            : `AR_COLLECTION:${dto.companyId}:${dto.customerId}:${dto.paymentDate}:${totalAmount}:${allocatedTotal.toString()}`

        const existing = await this.prisma.ficoArPayment.findUnique({
            where: { idempotencyKey },
            select: {
                id: true,
                paymentNumber: true,
                journalEntryId: true,
                allocatedAmount: true,
                unallocatedAmount: true,
            },
        })
        if (existing) {
            return {
                id: existing.id,
                paymentNumber: existing.paymentNumber,
                journalEntryId: existing.journalEntryId,
                allocatedAmount: money(existing.allocatedAmount).toString(),
                unallocatedAmount: money(existing.unallocatedAmount).toString(),
                duplicate: true,
                created: false,
            }
        }

        let bankGl: string
        if (dto.bankAccountId?.trim()) {
            const gl = await this.prisma.ficoGlAccount.findUnique({
                where: { id: dto.bankAccountId.trim() },
                select: { id: true },
            })
            if (!gl) {
                throw new BadRequestException('Cash/bank G/L account was not found.')
            }
            bankGl = gl.id
        } else {
            try {
                bankGl = (
                    await this.treasuryPayment.resolvePaymentAccount({
                        companyId: dto.companyId,
                        paymentMethodCode: dto.paymentMethodCode ?? 'CASH',
                        currencyCode: dto.currencyCode,
                        postingDate,
                        treasuryAccountId: dto.treasuryAccountId ?? null,
                        side: 'DEBIT',
                    })
                ).glAccountId
            } catch {
                bankGl = (
                    await this.resolveRuleLine({
                        companyId: dto.companyId,
                        postingDate,
                        currencyCode: dto.currencyCode,
                        key: 'BANK_ACCOUNT',
                        side: 'DEBIT',
                    })
                ).glAccountId
            }
        }
        const reconciliation = await this.resolveCustomerReconciliation({
            companyId: dto.companyId,
            customerId: dto.customerId,
            postingDate,
            currencyCode: dto.currencyCode,
        })

        // Full cash receipt always credits AR recon; allocations reduce DEBIT OIs,
        // and any remainder becomes a CREDIT UNAPPLIED_RECEIPT (same recon).
        const lines = [
            {
                glAccountId: bankGl,
                debit: totalAmount,
                credit: new Decimal(0),
                description: 'Customer collection — cash/bank',
            },
            {
                glAccountId: reconciliation.glAccountId,
                debit: new Decimal(0),
                credit: totalAmount,
                description: 'Customer collection — accounts receivable',
            },
        ]

        let paymentId: string | null = null
        let paymentNumber: string | null = null
        const journalResult = await this.journal.postAutomaticJournal({
            companyId: dto.companyId,
            documentType: 'AR_COLLECTION',
            documentDate: collectionDate,
            postingDate,
            currencyCode: dto.currencyCode,
            sourceModule: 'AR',
            sourceDocumentType: 'AR_COLLECTION',
            sourceDocumentId: idempotencyKey,
            customerId: dto.customerId,
            idempotencyKey,
            sourcePostingKey: idempotencyKey,
            description:
                dto.remarks?.trim() ||
                `Customer collection${dto.paymentReference ? ` ${dto.paymentReference}` : ''}`,
            reference: dto.paymentReference ?? null,
            lines,
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            actorUserId: user?.id ?? null,
            subledgerPosting: 'AR',
            afterPersist: async (tx, journalEntry) => {
                if (allocations.length) {
                    for (const allocation of allocations) {
                        await tx.$queryRaw`
                            SELECT id FROM fico_ar_open_items
                            WHERE id = ${allocation.openItemId}
                            FOR UPDATE
                        `
                    }
                }
                const lockedItems = allocations.length
                    ? await tx.ficoArOpenItem.findMany({
                          where: {
                              id: { in: allocations.map((a) => a.openItemId) },
                          },
                      })
                    : []
                for (const allocation of allocations) {
                    const item = lockedItems.find((i) => i.id === allocation.openItemId)
                    if (!item) {
                        throw new BadRequestException('AR open item not found for collection.')
                    }
                    if (item.companyId !== dto.companyId || item.customerId !== dto.customerId) {
                        throw new BadRequestException(
                            'Collection allocation must stay within company and customer.',
                        )
                    }
                    if (item.direction !== 'DEBIT') {
                        throw new BadRequestException(
                            'Collections allocate only to receivable (DEBIT) open items.',
                        )
                    }
                    if (item.itemType === 'MARKETPLACE_RECEIVABLE') {
                        throw new BadRequestException(
                            'Marketplace receivables can only be cleared through Record Marketplace Payout. Confirm the actual payout and deductions there; ordinary customer collections cannot clear marketplace AR.',
                        )
                    }
                    if (!['OPEN', 'PARTIALLY_CLEARED'].includes(item.status)) {
                        throw new BadRequestException(
                            'Collection target open item is not available.',
                        )
                    }
                    if (allocation.amount.gt(money(item.openAmount).plus(MONEY_TOLERANCE))) {
                        throw new BadRequestException(
                            'Collection allocation exceeds remaining open-item balance.',
                        )
                    }
                }

                const payment = await tx.ficoArPayment.create({
                    data: {
                        companyId: dto.companyId,
                        customerId: dto.customerId,
                        journalEntryId: journalEntry.id,
                        paymentNumber: `RCV-${journalEntry.documentNumber ?? journalEntry.id}`,
                        idempotencyKey,
                        paymentDate: collectionDate,
                        postingDate,
                        currencyCode: dto.currencyCode,
                        totalAmount,
                        cashAmount: totalAmount,
                        allocatedAmount: allocatedTotal,
                        unallocatedAmount: unallocated,
                        paymentMethodCode: dto.paymentMethodCode ?? null,
                        bankAccountId: dto.bankAccountId ?? null,
                        treasuryAccountId: dto.treasuryAccountId ?? null,
                        paymentReference: dto.paymentReference ?? null,
                        remarks: dto.remarks?.trim() || null,
                        status: 'POSTED',
                        createdBy: user?.id ?? null,
                    },
                })
                paymentId = payment.id
                paymentNumber = payment.paymentNumber
                for (const allocation of allocations) {
                    const item = lockedItems.find((i) => i.id === allocation.openItemId)!
                    await tx.ficoArPaymentAllocation.create({
                        data: {
                            paymentId: payment.id,
                            openItemId: item.id,
                            amount: allocation.amount,
                            status: 'CLEARED',
                        },
                    })
                    await this.syncOpenItemBalanceFromSettlements(tx, {
                        openItemId: item.id,
                        originalAmount: item.originalAmount,
                        clearingDate: postingDate,
                    })
                }
                if (unallocated.gt(0)) {
                    const unappliedDoc = await tx.ficoArDocument.create({
                        data: {
                            companyId: dto.companyId,
                            customerId: dto.customerId,
                            journalEntryId: journalEntry.id,
                            documentType: 'UNAPPLIED_RECEIPT',
                            status: 'POSTED',
                            referenceNumber: dto.paymentReference ?? payment.paymentNumber,
                            documentDate: collectionDate,
                            postingDate,
                            baselineDate: collectionDate,
                            currencyCode: dto.currencyCode,
                            netAmount: unallocated,
                            taxAmount: new Decimal(0),
                            grossAmount: unallocated,
                            receivableAmount: unallocated,
                            reconciliationAccountId: reconciliation.glAccountId,
                            reconciliationAccountCode: reconciliation.accountCode,
                        },
                    })
                    await tx.ficoArOpenItem.create({
                        data: {
                            companyId: dto.companyId,
                            customerId: dto.customerId,
                            documentId: unappliedDoc.id,
                            reconciliationAccountId: reconciliation.glAccountId,
                            itemType: 'UNAPPLIED_RECEIPT',
                            direction: 'CREDIT',
                            originalAmount: unallocated,
                            openAmount: unallocated,
                            currencyCode: dto.currencyCode,
                            baselineDate: collectionDate,
                            status: 'OPEN',
                        },
                    })
                }
                await tx.ficoAccountingAuditLog.create({
                    data: {
                        companyId: dto.companyId,
                        actorId: user?.id ?? null,
                        action: 'AR_COLLECTION_POST',
                        entityType: 'FicoArPayment',
                        entityId: payment.id,
                        newValues: {
                            journalEntryId: journalEntry.id,
                            totalAmount: totalAmount.toString(),
                            allocatedAmount: allocatedTotal.toString(),
                            unallocatedAmount: unallocated.toString(),
                        },
                    },
                })
            },
        })

        if (journalResult.duplicate) {
            const duplicate = await this.prisma.ficoArPayment.findUnique({
                where: { idempotencyKey },
                select: {
                    id: true,
                    paymentNumber: true,
                    journalEntryId: true,
                    allocatedAmount: true,
                    unallocatedAmount: true,
                },
            })
            if (duplicate) {
                return {
                    id: duplicate.id,
                    paymentNumber: duplicate.paymentNumber,
                    journalEntryId: duplicate.journalEntryId,
                    allocatedAmount: money(duplicate.allocatedAmount).toString(),
                    unallocatedAmount: money(duplicate.unallocatedAmount).toString(),
                    duplicate: true,
                    created: false,
                }
            }
        }

        if (paymentId && dto.attachment?.contentBase64) {
            await this.paymentAttachments.saveAttachment(
                paymentId,
                dto.attachment,
                user?.id ?? null,
            )
        }

        await this.recalculateCreditExposure(dto.companyId, dto.customerId)
        return {
            id: paymentId,
            paymentNumber,
            journalEntryId: journalResult.journalEntryId,
            allocatedAmount: allocatedTotal.toString(),
            unallocatedAmount: unallocated.toString(),
            duplicate: false,
            created: true,
        }
    }

    async getCollectionReference(companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const treasuryAccounts = await this.prisma.ficoTreasuryAccount.findMany({
            where: { companyId, status: 'ACTIVE', postingBlocked: false },
            include: {
                glAccount: {
                    select: { id: true, accountCode: true, accountName: true },
                },
            },
            orderBy: [{ accountCode: 'asc' }],
        })
        const bankGlAccounts = await this.prisma.ficoGlAccount.findMany({
            where: {
                OR: [
                    { accountCode: { startsWith: '1' } },
                    { accountName: { contains: 'Cash', mode: 'insensitive' } },
                    { accountName: { contains: 'Bank', mode: 'insensitive' } },
                ],
            },
            select: { id: true, accountCode: true, accountName: true },
            take: 80,
            orderBy: { accountCode: 'asc' },
        })
        return {
            paymentMethods: FICO_TREASURY_PAYMENT_METHOD_HINTS.map((row) => ({
                code: row.paymentMethodCode,
                label: row.label,
                settlementPattern: row.settlementPattern,
            })),
            treasuryAccounts: treasuryAccounts.map((row) => ({
                id: row.id,
                accountCode: row.accountCode,
                accountName: row.accountName,
                paymentMethodCode: row.paymentMethodCode,
                glAccountId: row.glAccountId,
                glAccount: row.glAccount,
            })),
            bankGlAccounts,
        }
    }

    async listPayments(query: FicoArPaymentQueryDto, user: Actor) {
        await this.access.assertAccess(user, query.companyId)
        const rows = await this.prisma.ficoArPayment.findMany({
            where: {
                companyId: query.companyId,
                ...(query.customerId ? { customerId: query.customerId } : {}),
                ...(query.status ? { status: query.status } : {}),
            },
            include: {
                customer: {
                    select: {
                        id: true,
                        customerNumber: true,
                        companyName: true,
                        contactName: true,
                    },
                },
                journalEntry: {
                    select: { id: true, documentNumber: true, status: true },
                },
                reversalJournalEntry: {
                    select: { id: true, documentNumber: true },
                },
                allocations: {
                    select: { id: true, amount: true, status: true, openItemId: true },
                },
                _count: { select: { attachments: true } },
            },
            orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
        })
        return rows.map((row) => ({
            ...row,
            totalAmount: money(row.totalAmount).toString(),
            cashAmount: money(row.cashAmount).toString(),
            allocatedAmount: money(row.allocatedAmount).toString(),
            unallocatedAmount: money(row.unallocatedAmount).toString(),
            allocations: row.allocations.map((allocation) => ({
                ...allocation,
                amount: money(allocation.amount).toString(),
            })),
            attachmentCount: row._count.attachments,
        }))
    }

    async getPayment(paymentId: string, companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const payment = await this.prisma.ficoArPayment.findFirst({
            where: { id: paymentId, companyId },
            include: {
                customer: {
                    select: {
                        id: true,
                        customerNumber: true,
                        companyName: true,
                        contactName: true,
                    },
                },
                journalEntry: {
                    select: { id: true, documentNumber: true, status: true, postingDate: true },
                },
                reversalJournalEntry: {
                    select: { id: true, documentNumber: true },
                },
                allocations: {
                    include: {
                        openItem: {
                            include: {
                                document: {
                                    select: {
                                        id: true,
                                        referenceNumber: true,
                                        documentType: true,
                                        documentDate: true,
                                        dueDate: true,
                                    },
                                },
                            },
                        },
                    },
                },
                attachments: {
                    where: { deletedAt: null },
                    orderBy: { uploadedAt: 'desc' },
                },
            },
        })
        if (!payment) throw new NotFoundException('AR collection not found.')
        return {
            ...payment,
            totalAmount: money(payment.totalAmount).toString(),
            cashAmount: money(payment.cashAmount).toString(),
            allocatedAmount: money(payment.allocatedAmount).toString(),
            unallocatedAmount: money(payment.unallocatedAmount).toString(),
            allocations: payment.allocations.map((allocation) => ({
                ...allocation,
                amount: money(allocation.amount).toString(),
                openItem: allocation.openItem
                    ? {
                          ...allocation.openItem,
                          originalAmount: money(allocation.openItem.originalAmount).toString(),
                          openAmount: money(allocation.openItem.openAmount).toString(),
                      }
                    : null,
            })),
        }
    }

    async reversePayment(
        paymentId: string,
        dto: ReverseFicoArDocumentDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const payment = await this.prisma.ficoArPayment.findUnique({
            where: { id: paymentId },
        })
        if (!payment || payment.companyId !== dto.companyId) {
            throw new NotFoundException('AR collection not found.')
        }
        if (payment.status === 'REVERSED') {
            return {
                paymentId: payment.id,
                reversalJournalEntryId: payment.reversalJournalEntryId,
                duplicate: true,
            }
        }

        const unappliedDocs = await this.prisma.ficoArDocument.findMany({
            where: {
                journalEntryId: payment.journalEntryId,
                documentType: 'UNAPPLIED_RECEIPT',
                status: 'POSTED',
            },
            include: { openItem: true },
        })
        for (const doc of unappliedDocs) {
            const item = doc.openItem
            if (!item) continue
            if (money(item.openAmount).plus(MONEY_TOLERANCE).lt(money(item.originalAmount))) {
                throw new ConflictException(
                    'Cannot reverse this collection because its unapplied receipt was already cleared against invoices. Reverse the AR clearing first.',
                )
            }
        }

        const reversal = await this.journal.reverseEntry(
            payment.journalEntryId,
            {
                companyId: dto.companyId,
                reason: dto.reason,
                postingDate: dto.postingDate,
            },
            { id: user?.id },
            {
                arSubledgerReversal: true,
                afterReverse: async (tx, result) => {
                    const allocations = await tx.ficoArPaymentAllocation.findMany({
                        where: { paymentId: payment.id, status: 'CLEARED' },
                    })
                    const itemIds = [
                        ...new Set(allocations.map((allocation) => allocation.openItemId)),
                    ]
                    const items = await this.lockAndLoadOpenItemIds(tx, itemIds)
                    await tx.ficoArPaymentAllocation.updateMany({
                        where: { paymentId: payment.id, status: 'CLEARED' },
                        data: {
                            status: 'REVERSED',
                            reversedAt: new Date(),
                        },
                    })
                    for (const item of items) {
                        await this.syncOpenItemBalanceFromSettlements(tx, {
                            openItemId: item.id,
                            originalAmount: item.originalAmount,
                        })
                    }
                    for (const doc of unappliedDocs) {
                        if (doc.openItem) {
                            await tx.ficoArOpenItem.update({
                                where: { id: doc.openItem.id },
                                data: {
                                    openAmount: new Decimal(0),
                                    status: 'REVERSED',
                                    clearedAt: new Date(),
                                },
                            })
                        }
                        await tx.ficoArDocument.update({
                            where: { id: doc.id },
                            data: {
                                status: 'REVERSED',
                                clearingJournalEntryId: result.reversal.id,
                            },
                        })
                    }
                    await tx.ficoArPayment.update({
                        where: { id: payment.id },
                        data: {
                            status: 'REVERSED',
                            reversalJournalEntryId: result.reversal.id,
                            reversalReason: dto.reason.trim(),
                            reversedAt: result.reversal.postedAt ?? new Date(),
                            reversedBy: user?.id ?? null,
                        },
                    })
                    await tx.ficoAccountingAuditLog.create({
                        data: {
                            companyId: dto.companyId,
                            actorId: user?.id ?? null,
                            action: 'AR_COLLECTION_REVERSE',
                            entityType: 'FicoArPayment',
                            entityId: payment.id,
                            newValues: {
                                reversalJournalEntryId: result.reversal.id,
                                allocationCount: allocations.length,
                            },
                            reason: dto.reason.trim(),
                        },
                    })
                },
            },
        )
        await this.recalculateCreditExposure(payment.companyId, payment.customerId)
        return { paymentId, ...reversal }
    }

    listAdjustmentReasons(query: FicoArAdjustmentReasonQueryDto) {
        return listArAdjustmentReasons(query.documentType).map((row) => ({
            code: row.code,
            label: row.label,
            requiresReferencedDocument: row.requiresReferencedDocument,
            requiresDetailReason: row.requiresDetailReason,
            requiresApproval: row.requiresApproval,
            offsetTransactionKeys: row.offsetTransactionKeys,
        }))
    }

    async postAdjustment(dto: CreateFicoArAdjustmentDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        const postingDate = day(dto.postingDate)
        const documentDate = day(dto.documentDate)
        const netAmount = money(dto.amount)
        const taxAmount = money(dto.taxAmount ?? 0)
        if (taxAmount.lt(0)) {
            throw new BadRequestException('Tax amount cannot be negative.')
        }
        let reasonDef
        try {
            reasonDef = resolveArAdjustmentReason(
                dto.documentType as ArAdjustmentDocumentType,
                dto.reasonCode,
            )
        } catch (error) {
            throw new BadRequestException(
                error instanceof Error ? error.message : 'Invalid adjustment reason.',
            )
        }
        if (reasonDef.requiresDetailReason && !dto.reason?.trim()) {
            throw new BadRequestException(
                `A detail reason is required for ${reasonDef.code}.`,
            )
        }
        if (reasonDef.requiresApproval && !dto.approvedBy?.trim()) {
            throw new BadRequestException(
                `Adjustment ${dto.documentType} / ${reasonDef.code} requires approvedBy authorization.`,
            )
        }
        if (dto.documentType === 'WRITE_OFF' && !dto.approvedBy?.trim()) {
            throw new BadRequestException(
                'Receivable write-offs require approvedBy authorization.',
            )
        }
        if (reasonDef.requiresReferencedDocument && !dto.referencedDocumentId?.trim()) {
            throw new BadRequestException(
                `Original document reference is required for ${reasonDef.code}.`,
            )
        }

        let referencedDocumentId: string | null = dto.referencedDocumentId?.trim() || null
        if (referencedDocumentId) {
            const referenced = await this.prisma.ficoArDocument.findFirst({
                where: {
                    id: referencedDocumentId,
                    companyId: dto.companyId,
                    customerId: dto.customerId,
                    status: 'POSTED',
                },
                select: { id: true, documentType: true },
            })
            if (!referenced) {
                throw new BadRequestException(
                    'Referenced AR document was not found for this customer and company.',
                )
            }
        }

        const reconciliation = await this.resolveCustomerReconciliation({
            companyId: dto.companyId,
            customerId: dto.customerId,
            postingDate,
            currencyCode: dto.currencyCode,
        })

        const increasesReceivable = dto.documentType === 'DEBIT_MEMO'
        const isAdvance = dto.documentType === 'ADVANCE'
        const isWriteOff = dto.documentType === 'WRITE_OFF'
        const isCreditMemo = dto.documentType === 'CREDIT_MEMO'
        let openItemRecon = reconciliation
        let lines: Array<{
            glAccountId: string
            debit: Decimal
            credit: Decimal
            description: string
        }>
        let grossAmount = netAmount.plus(taxAmount)
        let receivableAmount = grossAmount

        if (isAdvance) {
            const advance = await this.resolveRuleLineWithFallbacks({
                companyId: dto.companyId,
                postingDate,
                currencyCode: dto.currencyCode,
                keys: reasonDef.offsetTransactionKeys.length
                    ? reasonDef.offsetTransactionKeys
                    : ['CUSTOMER_ADVANCE'],
                side: 'CREDIT',
            })
            let bankGl: string
            if (dto.bankAccountId?.trim()) {
                const gl = await this.prisma.ficoGlAccount.findUnique({
                    where: { id: dto.bankAccountId.trim() },
                    select: { id: true },
                })
                if (!gl) throw new BadRequestException('Cash/bank G/L account was not found.')
                bankGl = gl.id
            } else {
                try {
                    bankGl = (
                        await this.treasuryPayment.resolvePaymentAccount({
                            companyId: dto.companyId,
                            paymentMethodCode: 'CASH',
                            currencyCode: dto.currencyCode,
                            postingDate,
                            treasuryAccountId: dto.treasuryAccountId ?? null,
                            side: 'DEBIT',
                        })
                    ).glAccountId
                } catch {
                    bankGl = (
                        await this.resolveRuleLineWithFallbacks({
                            companyId: dto.companyId,
                            postingDate,
                            currencyCode: dto.currencyCode,
                            keys: ['BANK_ACCOUNT', 'CASH_ON_HAND'],
                            side: 'DEBIT',
                        })
                    ).glAccountId
                }
            }
            openItemRecon = {
                glAccountId: advance.glAccountId,
                accountCode: advance.accountCode,
            }
            grossAmount = netAmount
            receivableAmount = netAmount
            lines = [
                {
                    glAccountId: bankGl,
                    debit: netAmount,
                    credit: new Decimal(0),
                    description: 'Customer advance — cash/bank',
                },
                {
                    glAccountId: advance.glAccountId,
                    debit: new Decimal(0),
                    credit: netAmount,
                    description: 'Customer advances liability',
                },
            ]
        } else if (isWriteOff) {
            const offset = await this.resolveRuleLineWithFallbacks({
                companyId: dto.companyId,
                postingDate,
                currencyCode: dto.currencyCode,
                keys: reasonDef.offsetTransactionKeys,
                side: 'DEBIT',
            })
            grossAmount = netAmount
            receivableAmount = netAmount
            lines = [
                {
                    glAccountId: offset.glAccountId,
                    debit: netAmount,
                    credit: new Decimal(0),
                    description: 'Bad debt / doubtful allowance',
                },
                {
                    glAccountId: reconciliation.glAccountId,
                    debit: new Decimal(0),
                    credit: netAmount,
                    description: 'Receivable write-off',
                },
            ]
        } else if (isCreditMemo) {
            const salesReturn = await this.resolveRuleLineWithFallbacks({
                companyId: dto.companyId,
                postingDate,
                currencyCode: dto.currencyCode,
                keys: reasonDef.offsetTransactionKeys,
                side: 'DEBIT',
            })
            lines = [
                {
                    glAccountId: salesReturn.glAccountId,
                    debit: netAmount,
                    credit: new Decimal(0),
                    description: 'Sales returns and allowances',
                },
            ]
            if (taxAmount.gt(0)) {
                const outputTax = await this.resolveRuleLineWithFallbacks({
                    companyId: dto.companyId,
                    postingDate,
                    currencyCode: dto.currencyCode,
                    keys: ['OUTPUT_TAX', 'OUTPUT_VAT'],
                    side: 'DEBIT',
                })
                lines.push({
                    glAccountId: outputTax.glAccountId,
                    debit: taxAmount,
                    credit: new Decimal(0),
                    description: 'Output VAT adjustment',
                })
            }
            lines.push({
                glAccountId: reconciliation.glAccountId,
                debit: new Decimal(0),
                credit: grossAmount,
                description: 'Customer receivable reduction',
            })
        } else {
            // DEBIT_MEMO
            const revenue = await this.resolveRuleLineWithFallbacks({
                companyId: dto.companyId,
                postingDate,
                currencyCode: dto.currencyCode,
                keys: reasonDef.offsetTransactionKeys.length
                    ? reasonDef.offsetTransactionKeys
                    : ['SALES_REVENUE', 'AP_ADJUSTMENT'],
                side: 'CREDIT',
            })
            lines = [
                {
                    glAccountId: reconciliation.glAccountId,
                    debit: grossAmount,
                    credit: new Decimal(0),
                    description: 'Customer receivable increase',
                },
                {
                    glAccountId: revenue.glAccountId,
                    debit: new Decimal(0),
                    credit: netAmount,
                    description: 'Revenue / debit adjustment',
                },
            ]
            if (taxAmount.gt(0)) {
                const outputTax = await this.resolveRuleLineWithFallbacks({
                    companyId: dto.companyId,
                    postingDate,
                    currencyCode: dto.currencyCode,
                    keys: ['OUTPUT_TAX', 'OUTPUT_VAT'],
                    side: 'CREDIT',
                })
                lines.push({
                    glAccountId: outputTax.glAccountId,
                    debit: new Decimal(0),
                    credit: taxAmount,
                    description: 'Output VAT',
                })
            }
        }

        const idempotencyKey =
            dto.idempotencyKey?.trim()
                ? `AR_${dto.documentType}:${dto.companyId}:${dto.idempotencyKey.trim()}`
                : `AR_${dto.documentType}:${dto.companyId}:${dto.customerId}:${dto.referenceNumber ?? dto.postingDate}:${netAmount.toString()}`
        const openDirection = increasesReceivable ? 'DEBIT' : 'CREDIT'
        let documentId: string | null = null
        const journalResult = await this.journal.postAutomaticJournal({
            companyId: dto.companyId,
            documentType: `AR_${dto.documentType}`,
            documentDate,
            postingDate,
            currencyCode: dto.currencyCode,
            sourceModule: 'AR',
            sourceDocumentType: dto.documentType,
            sourceDocumentId: idempotencyKey,
            customerId: dto.customerId,
            idempotencyKey,
            description:
                dto.reason?.trim() ||
                `Customer ${dto.documentType.replaceAll('_', ' ').toLowerCase()}`,
            reference: dto.referenceNumber ?? null,
            lines,
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            actorUserId: user?.id ?? null,
            subledgerPosting: 'AR',
            afterPersist: async (tx, journalEntry) => {
                const document = await tx.ficoArDocument.create({
                    data: {
                        companyId: dto.companyId,
                        customerId: dto.customerId,
                        journalEntryId: journalEntry.id,
                        documentType: dto.documentType,
                        status: 'POSTED',
                        referenceNumber: dto.referenceNumber,
                        reasonCode: reasonDef.code,
                        reasonDetail: dto.reason?.trim() || null,
                        referencedDocumentId,
                        approvedBy: dto.approvedBy?.trim() || null,
                        bankAccountId: dto.bankAccountId ?? null,
                        treasuryAccountId: dto.treasuryAccountId ?? null,
                        documentDate,
                        postingDate,
                        baselineDate: documentDate,
                        dueDate: dto.dueDate ? day(dto.dueDate) : null,
                        currencyCode: dto.currencyCode,
                        netAmount,
                        taxAmount: isAdvance || isWriteOff ? new Decimal(0) : taxAmount,
                        grossAmount,
                        receivableAmount,
                        taxCodeId: dto.taxCodeId ?? null,
                        reconciliationAccountId: openItemRecon.glAccountId,
                        reconciliationAccountCode: openItemRecon.accountCode,
                        createdBy: user?.id ?? null,
                    },
                })
                documentId = document.id
                await tx.ficoArOpenItem.create({
                    data: {
                        companyId: dto.companyId,
                        customerId: dto.customerId,
                        documentId: document.id,
                        reconciliationAccountId: openItemRecon.glAccountId,
                        itemType: dto.documentType,
                        direction: openDirection,
                        originalAmount: receivableAmount,
                        openAmount: receivableAmount,
                        currencyCode: dto.currencyCode,
                        baselineDate: documentDate,
                        dueDate: dto.dueDate ? day(dto.dueDate) : null,
                        status: 'OPEN',
                    },
                })
                await tx.ficoAccountingAuditLog.create({
                    data: {
                        companyId: dto.companyId,
                        actorId: user?.id ?? null,
                        action: 'AR_ADJUSTMENT_POST',
                        entityType: 'FicoArDocument',
                        entityId: document.id,
                        newValues: {
                            documentType: dto.documentType,
                            reasonCode: reasonDef.code,
                            journalEntryId: journalEntry.id,
                            receivableAmount: receivableAmount.toString(),
                            referencedDocumentId,
                            approvedBy: dto.approvedBy?.trim() || null,
                        },
                        reason: dto.reason?.trim() || null,
                    },
                })
            },
        })

        if (documentId && dto.attachment?.contentBase64) {
            await this.documentAttachments.saveAttachment(
                documentId,
                dto.attachment,
                user?.id ?? null,
            )
        }

        await this.recalculateCreditExposure(dto.companyId, dto.customerId)
        return {
            id: documentId,
            journalEntryId: journalResult.journalEntryId,
            documentNumber: journalResult.documentNumber,
            duplicate: journalResult.duplicate,
            created: journalResult.created,
        }
    }

    async reverseDocument(
        documentId: string,
        dto: ReverseFicoArDocumentDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const document = await this.prisma.ficoArDocument.findUnique({
            where: { id: documentId },
            include: { openItem: true },
        })
        if (!document || document.companyId !== dto.companyId) {
            throw new NotFoundException('AR document not found.')
        }
        if (document.status === 'REVERSED') {
            return {
                documentId,
                reversalJournalEntryId: document.reversalJournalEntryId,
                duplicate: true,
            }
        }
        if (
            document.sourceSalesInvoiceId ||
            document.sourceSalesOrderId ||
            document.sourcePosReceivableId ||
            document.sourceExtPlatformTransactionId
        ) {
            throw new BadRequestException(
                'SD/POS-generated AR documents must be reversed through the owning source module so operational and financial state stay aligned.',
            )
        }
        if (document.openItem) {
            const [paymentClearings, internalClearings] = await Promise.all([
                this.prisma.ficoArPaymentAllocation.count({
                    where: {
                        openItemId: document.openItem.id,
                        status: 'CLEARED',
                    },
                }),
                this.prisma.ficoArClearingLine.count({
                    where: {
                        status: 'CLEARED',
                        OR: [
                            { debitOpenItemId: document.openItem.id },
                            { creditOpenItemId: document.openItem.id },
                        ],
                    },
                }),
            ])
            if (paymentClearings || internalClearings) {
                throw new BadRequestException(
                    'Reverse collections or AR clearing before reversing this AR document.',
                )
            }
        }

        const reversal = await this.journal.reverseEntry(
            document.journalEntryId,
            {
                companyId: dto.companyId,
                reason: dto.reason,
                postingDate: dto.postingDate,
            },
            { id: user?.id },
            {
                arSubledgerReversal: true,
                afterReverse: async (tx, result) => {
                    await tx.ficoArDocument.update({
                        where: { id: document.id },
                        data: {
                            status: 'REVERSED',
                            reversalJournalEntryId: result.reversal.id,
                            reversalReason: dto.reason.trim(),
                            reversedAt: result.reversal.postedAt ?? new Date(),
                            reversedBy: user?.id ?? null,
                        },
                    })
                    if (document.openItem) {
                        await tx.ficoArOpenItem.update({
                            where: { id: document.openItem.id },
                            data: {
                                openAmount: new Decimal(0),
                                status: 'REVERSED',
                                clearedAt: null,
                            },
                        })
                    }
                    await tx.ficoAccountingAuditLog.create({
                        data: {
                            companyId: dto.companyId,
                            actorId: user?.id ?? null,
                            action: 'AR_DOCUMENT_REVERSE',
                            entityType: 'FicoArDocument',
                            entityId: document.id,
                            newValues: {
                                reversalJournalEntryId: result.reversal.id,
                                documentType: document.documentType,
                            },
                            reason: dto.reason.trim(),
                        },
                    })
                },
            },
        )
        await this.recalculateCreditExposure(document.companyId, document.customerId)
        return { documentId, ...reversal }
    }

    /**
     * Closes the AR subledger after FICO has reversed the EPT revenue journal.
     * This is a non-cash debit/credit open-item clearing: it never creates a
     * payment or changes collection totals.
     */
    async reconcileExternalPlatformSalesReversal(input: {
        companyId: string
        transactionId: string
        reversalJournalEntryId?: string
        actorId?: string | null
        reason?: string | null
        user?: Actor
    }) {
        if (input.user) await this.access.assertAccess(input.user, input.companyId)
        const actorId = input.actorId ?? input.user?.id ?? null
        const document = await this.prisma.ficoArDocument.findFirst({
            where: {
                companyId: input.companyId,
                sourceExtPlatformTransactionId: input.transactionId,
            },
            include: {
                openItem: true,
                sourceExtPlatformTransaction: { select: { transactionNumber: true, voidReason: true } },
            },
        })
        if (!document) {
            return { created: false, skipped: true, reason: 'No marketplace AR document exists.' }
        }

        const reversal = input.reversalJournalEntryId
            ? await this.prisma.ficoJournalEntry.findFirst({
                  where: {
                      id: input.reversalJournalEntryId,
                      companyId: input.companyId,
                      reversalOfId: document.journalEntryId,
                      status: 'POSTED',
                  },
                  select: { id: true, documentNumber: true, postingDate: true, documentDate: true },
              })
            : await this.prisma.ficoJournalEntry.findFirst({
                  where: {
                      companyId: input.companyId,
                      reversalOfId: document.journalEntryId,
                      status: 'POSTED',
                  },
                  select: { id: true, documentNumber: true, postingDate: true, documentDate: true },
                  orderBy: { createdAt: 'desc' },
              })
        if (!reversal) {
            throw new ConflictException('A posted FICO revenue reversal is required before closing marketplace AR.')
        }
        const existingClearing = await this.prisma.ficoArClearing.findUnique({
            where: { idempotencyKey: `AR_EPT_SALES_REVERSAL:${input.companyId}:${input.transactionId}:${reversal.id}` },
            select: { id: true, clearingNumber: true },
        })
        if (existingClearing) {
            return { created: false, duplicate: true, clearingId: existingClearing.id, clearingNumber: existingClearing.clearingNumber, reversalJournalEntryId: reversal.id, reversalDocumentNumber: reversal.documentNumber }
        }
        const originalOpenItem = document.openItem
        if (!originalOpenItem) {
            throw new ConflictException('Marketplace AR has no open item to reconcile against the reversal.')
        }

        const [activePayments, activeClearings, activeFees] = await Promise.all([
            this.prisma.ficoArPaymentAllocation.findMany({
                where: {
                    openItemId: originalOpenItem.id,
                    status: 'CLEARED',
                    payment: { status: 'POSTED' },
                },
                select: { id: true },
                take: 1,
            }),
            this.prisma.ficoArClearingLine.findMany({
                where: {
                    OR: [
                        { debitOpenItemId: originalOpenItem.id },
                        { creditOpenItemId: originalOpenItem.id },
                    ],
                    status: 'CLEARED',
                    clearing: { status: 'POSTED' },
                },
                select: { id: true },
                take: 1,
            }),
            this.prisma.ficoArMarketplaceFeeDeduction.findMany({
                where: { arDocumentId: document.id, status: 'APPLIED' },
                select: { id: true },
                take: 1,
            }),
        ])
        if (activePayments.length || activeClearings.length || activeFees.length) {
            throw new ConflictException(
                'Reverse active customer or marketplace receipts and fee deductions through FICO before reconciling the sales reversal.',
            )
        }

        const amount = money(document.receivableAmount)
        const clearingDate = day(reversal.postingDate)
        const idempotencyKey = `AR_EPT_SALES_REVERSAL:${input.companyId}:${input.transactionId}:${reversal.id}`
        let clearingId: string | null = null
        await this.prisma.$transaction(async (tx) => {
            const reversalDocument = await tx.ficoArDocument.create({
                data: {
                    companyId: document.companyId,
                    customerId: document.customerId,
                    journalEntryId: reversal.id,
                    originalDocumentId: document.id,
                    documentType: 'SALES_REVERSAL',
                    status: 'POSTED',
                    referenceNumber: reversal.documentNumber,
                    reasonCode: 'SALES_REVERSAL',
                    reasonDetail: input.reason?.trim() || document.reversalReason || document.sourceExtPlatformTransaction?.voidReason || 'Marketplace sale revenue reversed',
                    documentDate: day(reversal.documentDate ?? reversal.postingDate),
                    postingDate: clearingDate,
                    baselineDate: clearingDate,
                    dueDate: clearingDate,
                    currencyCode: document.currencyCode,
                    netAmount: document.netAmount,
                    taxAmount: document.taxAmount,
                    grossAmount: amount,
                    receivableAmount: amount,
                    reconciliationAccountId: document.reconciliationAccountId,
                    reconciliationAccountCode: document.reconciliationAccountCode,
                    reversalReason: input.reason?.trim() || document.reversalReason || null,
                    reversedAt: new Date(),
                    reversedBy: actorId,
                    createdBy: actorId,
                },
            })
            const reversalItem = await tx.ficoArOpenItem.create({
                data: {
                    companyId: document.companyId,
                    customerId: document.customerId,
                    documentId: reversalDocument.id,
                    reconciliationAccountId: document.reconciliationAccountId,
                    itemType: 'SALES_REVERSAL',
                    direction: 'CREDIT',
                    originalAmount: amount,
                    settledAmount: new Decimal(0),
                    openAmount: amount,
                    currencyCode: document.currencyCode,
                    baselineDate: clearingDate,
                    dueDate: clearingDate,
                },
            })
            const clearing = await tx.ficoArClearing.create({
                data: {
                    companyId: document.companyId,
                    customerId: document.customerId,
                    clearingNumber: `ARCLR-${reversal.documentNumber ?? reversal.id}`,
                    idempotencyKey,
                    clearingDate,
                    currencyCode: document.currencyCode,
                    totalAmount: amount,
                    reasonCode: 'SALES_REVERSAL',
                    reasonDetail: input.reason?.trim() || document.reversalReason || document.sourceExtPlatformTransaction?.voidReason || null,
                    reference: `${document.sourceExtPlatformTransaction?.transactionNumber ?? input.transactionId} reversed by ${reversal.documentNumber ?? reversal.id}`,
                    status: 'POSTED',
                    createdBy: actorId,
                },
            })
            clearingId = clearing.id
            await tx.ficoArClearingLine.create({
                data: {
                    clearingId: clearing.id,
                    debitOpenItemId: originalOpenItem.id,
                    creditOpenItemId: reversalItem.id,
                    amount,
                    status: 'CLEARED',
                },
            })
            await this.syncOpenItemBalanceFromSettlements(tx, {
                openItemId: originalOpenItem.id,
                originalAmount: originalOpenItem.originalAmount,
                clearingDate,
            })
            await this.syncOpenItemBalanceFromSettlements(tx, {
                openItemId: reversalItem.id,
                originalAmount: amount,
                clearingDate,
            })
            await tx.ficoArDocument.update({
                where: { id: document.id },
                data: {
                    status: 'REVERSED',
                    reversalJournalEntryId: reversal.id,
                    reversalReason: input.reason?.trim() || document.reversalReason || null,
                    reversedAt: new Date(),
                    reversedBy: actorId,
                },
            })
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId: document.companyId,
                    actorId,
                    action: 'AR_SALES_REVERSAL_CLEARING',
                    entityType: 'FicoArClearing',
                    entityId: clearing.id,
                    reason: input.reason?.trim() || document.reversalReason || document.sourceExtPlatformTransaction?.voidReason || 'Revenue reversal',
                    newValues: {
                        reasonCode: 'SALES_REVERSAL',
                        originalDocumentId: document.id,
                        reversalDocumentId: reversalDocument.id,
                        originalJournalDocumentNumber: document.referenceNumber,
                        reversalJournalDocumentNumber: reversal.documentNumber,
                        amount: amount.toString(),
                        nonCash: true,
                    },
                },
            })
        }, { isolationLevel: 'Serializable' })
        await this.recalculateCreditExposure(document.companyId, document.customerId)
        return { created: true, duplicate: false, clearingId, reversalJournalEntryId: reversal.id, reversalDocumentNumber: reversal.documentNumber, amount: amount.toString(), reasonCode: 'SALES_REVERSAL' }
    }

    async postClearing(dto: CreateFicoArClearingDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        const clearingDate = day(dto.clearingDate)
        const currencyCode = dto.currencyCode.trim().toUpperCase()
        const allocations = dto.allocations.map((allocation) => ({
            debitOpenItemId: allocation.debitOpenItemId,
            creditOpenItemId: allocation.creditOpenItemId,
            amount: money(allocation.amount),
        }))
        const duplicatePair = new Set<string>()
        for (const allocation of allocations) {
            if (allocation.debitOpenItemId === allocation.creditOpenItemId) {
                throw new BadRequestException(
                    'A clearing allocation requires two different open items.',
                )
            }
            const signature = `${allocation.debitOpenItemId}:${allocation.creditOpenItemId}`
            if (duplicatePair.has(signature)) {
                throw new BadRequestException(
                    'A clearing may allocate each debit/credit item pair only once.',
                )
            }
            duplicatePair.add(signature)
        }
        const totalAmount = allocations.reduce(
            (total, allocation) => total.plus(allocation.amount),
            new Decimal(0),
        )
        if (!totalAmount.gt(0)) {
            throw new BadRequestException('AR clearing total must be greater than zero.')
        }
        const idempotencyKey = this.clearingIdempotencyKey(dto, allocations)
        const existing = await this.prisma.ficoArClearing.findUnique({
            where: { idempotencyKey },
            select: { id: true, journalEntryId: true, clearingNumber: true },
        })
        if (existing) return { ...existing, duplicate: true, created: false }

        const openItemIds = [
            ...new Set(
                allocations.flatMap((allocation) => [
                    allocation.debitOpenItemId,
                    allocation.creditOpenItemId,
                ]),
            ),
        ]
        const openItems = await this.prisma.ficoArOpenItem.findMany({
            where: { id: { in: openItemIds } },
            include: { document: true },
        })
        this.assertClearingOpenItems({
            openItems,
            allocations,
            companyId: dto.companyId,
            customerId: dto.customerId,
            currencyCode,
        })
        const reasonCode = dto.reasonCode ?? 'AUTHORIZED_ADJUSTMENT'
        if (reasonCode === 'MARKETPLACE_SETTLEMENT') {
            throw new BadRequestException('Marketplace payout clearing must use the Record Marketplace Payout workflow.')
        }
        if (reasonCode === 'CUSTOMER_PAYMENT' && !allocations.every((allocation) => {
            const creditItem = openItems.find((item) => item.id === allocation.creditOpenItemId)
            return creditItem?.itemType === 'UNAPPLIED_RECEIPT'
        })) {
            throw new BadRequestException('Customer payment clearing must apply an existing unapplied receipt to the receivable.')
        }
        if (reasonCode === 'CREDIT_MEMO' && !allocations.every((allocation) => {
            const creditItem = openItems.find((item) => item.id === allocation.creditOpenItemId)
            return creditItem?.itemType === 'CREDIT_MEMO'
        })) {
            throw new BadRequestException('Credit memo clearing must use a posted credit memo open item.')
        }
        if (
            ['WRITE_OFF', 'AUTHORIZED_ADJUSTMENT'].includes(reasonCode) &&
            !dto.reasonDetail?.trim()
        ) {
            throw new BadRequestException('Enter the approved adjustment or write-off reason.')
        }

        // Dr credit-side recon (CM / advance / unapplied); Cr debit-side recon (invoice).
        const debitByAccount = new Map<string, Decimal>()
        const creditByAccount = new Map<string, Decimal>()
        for (const allocation of allocations) {
            const debitItem = openItems.find(
                (item) => item.id === allocation.debitOpenItemId,
            )!
            const creditItem = openItems.find(
                (item) => item.id === allocation.creditOpenItemId,
            )!
            debitByAccount.set(
                creditItem.reconciliationAccountId!,
                (debitByAccount.get(creditItem.reconciliationAccountId!) ?? new Decimal(0)).plus(
                    allocation.amount,
                ),
            )
            creditByAccount.set(
                debitItem.reconciliationAccountId!,
                (creditByAccount.get(debitItem.reconciliationAccountId!) ?? new Decimal(0)).plus(
                    allocation.amount,
                ),
            )
        }

        // Same-recon pairs net within one G/L account — subledger-only (no journal).
        // Different recon (e.g. advance liability → AR) posts the transfer.
        const needsJournalTransfer = this.clearingNeedsGlTransfer(
            debitByAccount,
            creditByAccount,
        )
        const journalLines = needsJournalTransfer
            ? [
                  ...[...debitByAccount.entries()].map(([glAccountId, amount]) => ({
                      glAccountId,
                      debit: amount,
                      credit: new Decimal(0),
                      description: 'Customer credit / advance clearing',
                  })),
                  ...[...creditByAccount.entries()].map(([glAccountId, amount]) => ({
                      glAccountId,
                      debit: new Decimal(0),
                      credit: amount,
                      description: 'Customer receivable clearing',
                  })),
              ]
            : []

        const persistClearingRows = async (
            tx: Prisma.TransactionClient,
            journalEntryId: string | null,
            clearingNumber: string,
        ) => {
            const currentItems = await this.lockAndLoadOpenItemIds(tx, openItemIds)
            this.assertClearingOpenItems({
                openItems: currentItems,
                allocations,
                companyId: dto.companyId,
                customerId: dto.customerId,
                currencyCode,
            })
            const clearing = await tx.ficoArClearing.create({
                data: {
                    companyId: dto.companyId,
                    customerId: dto.customerId,
                    journalEntryId,
                    clearingNumber,
                    idempotencyKey,
                    clearingDate,
                    currencyCode,
                    totalAmount,
                    reasonCode,
                    reasonDetail: dto.reasonDetail?.trim() || null,
                    reference: dto.reference?.trim() || null,
                    status: 'POSTED',
                    createdBy: user?.id ?? null,
                },
            })
            for (const allocation of allocations) {
                await tx.ficoArClearingLine.create({
                    data: {
                        clearingId: clearing.id,
                        debitOpenItemId: allocation.debitOpenItemId,
                        creditOpenItemId: allocation.creditOpenItemId,
                        amount: allocation.amount,
                        status: 'CLEARED',
                    },
                })
            }
            for (const item of currentItems) {
                await this.syncOpenItemBalanceFromSettlements(tx, {
                    openItemId: item.id,
                    originalAmount: item.originalAmount,
                    clearingDate,
                })
            }
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId: dto.companyId,
                    actorId: user?.id ?? null,
                    action: 'AR_CLEARING_POST',
                    entityType: 'FicoArClearing',
                    entityId: clearing.id,
                    newValues: {
                        journalEntryId,
                        totalAmount: totalAmount.toString(),
                        reasonCode,
                        triggerEvent: 'ARClearingPosted',
                        reasonDetail: dto.reasonDetail?.trim() || null,
                        allocationCount: allocations.length,
                        nonPosting: !journalEntryId,
                    },
                },
            })
            return clearing
        }

        let clearingId: string | null = null
        let journalEntryId: string | null = null
        let documentNumber: string | null = null
        let duplicate = false
        let created = true

        if (!needsJournalTransfer) {
            const clearing = await this.prisma.$transaction(async (tx) => {
                const numberSeed = `NP-${Date.now().toString(36).toUpperCase()}`
                return persistClearingRows(tx, null, `ARCLR-${numberSeed}`)
            })
            clearingId = clearing.id
        } else {
            const journalResult = await this.journal.postAutomaticJournal({
                companyId: dto.companyId,
                documentType: 'AR_CLEARING',
                documentDate: clearingDate,
                postingDate: clearingDate,
                currencyCode,
                sourceModule: 'AR',
                sourceDocumentType: 'AR_CLEARING',
                sourceDocumentId: idempotencyKey,
                customerId: dto.customerId,
                idempotencyKey,
                sourcePostingKey: idempotencyKey,
                description: `Customer AR clearing${dto.reference?.trim() ? ` ${dto.reference.trim()}` : ''}`,
                reference: dto.reference?.trim() || null,
                lines: journalLines,
                metadata: {
                    arClearing: true,
                    allocationCount: allocations.length,
                },
                postImmediately: true,
                postingSource: 'AUTOMATIC',
                actorUserId: user?.id ?? null,
                subledgerPosting: 'AR',
                afterPersist: async (tx, journal) => {
                    const clearing = await persistClearingRows(
                        tx,
                        journal.id,
                        `ARCLR-${journal.documentNumber ?? journal.id}`,
                    )
                    clearingId = clearing.id
                },
            })
            journalEntryId = journalResult.journalEntryId
            documentNumber = journalResult.documentNumber
            duplicate = journalResult.duplicate
            created = journalResult.created
            if (journalResult.duplicate) {
                const existingClearing = await this.prisma.ficoArClearing.findUnique({
                    where: { idempotencyKey },
                    select: { id: true, journalEntryId: true, clearingNumber: true },
                })
                if (existingClearing) {
                    return { ...existingClearing, duplicate: true, created: false }
                }
            }
        }

        await this.recalculateCreditExposure(dto.companyId, dto.customerId)
        return {
            id: clearingId,
            journalEntryId,
            documentNumber,
            duplicate,
            created,
        }
    }

    async reverseClearing(
        clearingId: string,
        dto: ReverseFicoArDocumentDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        if (!dto.reason?.trim()) {
            throw new BadRequestException('A reversal reason is required.')
        }
        const clearing = await this.prisma.ficoArClearing.findUnique({
            where: { id: clearingId },
        })
        if (!clearing || clearing.companyId !== dto.companyId) {
            throw new NotFoundException('AR clearing not found.')
        }
        if (clearing.status === 'REVERSED') {
            return {
                clearingId,
                reversalJournalEntryId: clearing.reversalJournalEntryId,
                duplicate: true,
            }
        }

        const restoreClearingSubledger = async (
            tx: Prisma.TransactionClient,
            reversalJournalEntryId: string | null,
            reversedAt: Date,
        ) => {
            const lines = await tx.ficoArClearingLine.findMany({
                where: { clearingId: clearing.id, status: 'CLEARED' },
            })
            const itemIds = [
                ...new Set(
                    lines.flatMap((line) => [
                        line.debitOpenItemId,
                        line.creditOpenItemId,
                    ]),
                ),
            ]
            const items = await this.lockAndLoadOpenItemIds(tx, itemIds)
            await tx.ficoArClearingLine.updateMany({
                where: { clearingId: clearing.id, status: 'CLEARED' },
                data: {
                    status: 'REVERSED',
                    reversedAt: new Date(),
                },
            })
            for (const item of items) {
                await this.syncOpenItemBalanceFromSettlements(tx, {
                    openItemId: item.id,
                    originalAmount: item.originalAmount,
                })
            }
            await tx.ficoArClearing.update({
                where: { id: clearing.id },
                data: {
                    status: 'REVERSED',
                    reversalJournalEntryId,
                    reversalReason: dto.reason.trim(),
                    reversedAt,
                    reversedBy: user?.id ?? null,
                },
            })
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId: dto.companyId,
                    actorId: user?.id ?? null,
                    action: 'AR_CLEARING_REVERSE',
                    entityType: 'FicoArClearing',
                    entityId: clearing.id,
                    newValues: {
                        reversalJournalEntryId,
                        allocationCount: lines.length,
                        nonPosting: !clearing.journalEntryId,
                    },
                    reason: dto.reason.trim(),
                },
            })
        }

        // Subledger-only clearings must not mint an unnecessary reversing journal.
        if (!clearing.journalEntryId) {
            await this.postingValidation.validate({
                companyId: dto.companyId,
                postingDate: dto.postingDate
                    ? day(dto.postingDate)
                    : clearing.clearingDate,
                currencyCode: clearing.currencyCode,
                source: 'AUTOMATIC',
                lines: [],
            })
            await this.prisma.$transaction(async (tx) => {
                await restoreClearingSubledger(tx, null, new Date())
            })
            await this.recalculateCreditExposure(clearing.companyId, clearing.customerId)
            return {
                clearingId,
                reversalJournalEntryId: null,
                duplicate: false,
            }
        }

        const reversal = await this.journal.reverseEntry(
            clearing.journalEntryId,
            {
                companyId: dto.companyId,
                reason: dto.reason,
                postingDate: dto.postingDate,
            },
            { id: user?.id },
            {
                arSubledgerReversal: true,
                afterReverse: async (tx, result) => {
                    await restoreClearingSubledger(
                        tx,
                        result.reversal.id,
                        result.reversal.postedAt ?? new Date(),
                    )
                },
            },
        )
        await this.recalculateCreditExposure(clearing.companyId, clearing.customerId)
        return { clearingId, ...reversal }
    }

    async listClearings(query: FicoArClearingQueryDto, user: Actor) {
        await this.access.assertAccess(user, query.companyId)
        const rows = await this.prisma.ficoArClearing.findMany({
            where: {
                companyId: query.companyId,
                ...(query.customerId ? { customerId: query.customerId } : {}),
                ...(query.status ? { status: query.status } : {}),
            },
            include: {
                customer: {
                    select: {
                        id: true,
                        customerNumber: true,
                        companyName: true,
                        contactName: true,
                    },
                },
                journalEntry: {
                    select: { id: true, documentNumber: true, status: true },
                },
                reversalJournalEntry: {
                    select: { id: true, documentNumber: true },
                },
                lines: {
                    include: {
                        debitOpenItem: {
                            select: {
                                id: true,
                                itemType: true,
                                direction: true,
                                document: {
                                    select: { id: true, referenceNumber: true },
                                },
                            },
                        },
                        creditOpenItem: {
                            select: {
                                id: true,
                                itemType: true,
                                direction: true,
                                document: {
                                    select: { id: true, referenceNumber: true },
                                },
                            },
                        },
                    },
                },
            },
            orderBy: [{ clearingDate: 'desc' }, { createdAt: 'desc' }],
        })
        return rows.map((row) => ({
            ...row,
            totalAmount: money(row.totalAmount).toString(),
            lines: row.lines.map((line) => ({
                ...line,
                amount: money(line.amount).toString(),
            })),
        }))
    }

    async getOpenItemClearingHistory(
        openItemId: string,
        companyId: string,
        user: Actor,
    ) {
        await this.access.assertAccess(user, companyId)
        const item = await this.prisma.ficoArOpenItem.findFirst({
            where: { id: openItemId, companyId },
            include: {
                customer: {
                    select: {
                        id: true,
                        customerNumber: true,
                        companyName: true,
                        contactName: true,
                    },
                },
                document: {
                    select: {
                        id: true,
                        documentType: true,
                        referenceNumber: true,
                        journalEntryId: true,
                        journalEntry: { select: { documentNumber: true, postedAt: true } },
                        reversalJournalEntryId: true,
                        reversalJournalEntry: { select: { documentNumber: true } },
                        reasonCode: true,
                        reasonDetail: true,
                        receivableAmount: true,
                        status: true,
                        sourceExtPlatformTransaction: {
                            select: {
                                id: true,
                                transactionNumber: true,
                                settlementReference: true,
                                actualPayout: true,
                                actualPlatformFees: true,
                                settlementJournalEntry: {
                                    select: { id: true, documentNumber: true, status: true, postedAt: true },
                                },
                            },
                        },
                    },
                },
                paymentAllocations: {
                    include: {
                        payment: {
                            select: {
                                id: true,
                                paymentNumber: true,
                                paymentDate: true,
                                postingDate: true,
                                currencyCode: true,
                                cashAmount: true,
                                totalAmount: true,
                                allocatedAmount: true,
                                paymentReference: true,
                                treasuryAccountId: true,
                                status: true,
                                journalEntryId: true,
                                journalEntry: { select: { documentNumber: true, postedAt: true } },
                                paymentMethodCode: true,
                                reversalJournalEntryId: true,
                                reversalJournalEntry: { select: { documentNumber: true } },
                                createdBy: true,
                                createdAt: true,
                                reversedBy: true,
                                reversalReason: true,
                            },
                        },
                    },
                    orderBy: { createdAt: 'asc' },
                },
                marketplaceSettlementAllocations: {
                    include: {
                        settlement: {
                            include: {
                                bankStatementLine: { select: { id: true, externalId: true, reference: true, statementDate: true, status: true } },
                                treasuryAccount: { select: { accountCode: true, accountName: true } },
                            },
                        },
                    },
                    orderBy: { createdAt: 'asc' },
                },
                debitClearingLines: {
                    include: {
                        clearing: {
                            select: {
                                id: true,
                                clearingNumber: true,
                                clearingDate: true,
                                status: true,
                                journalEntryId: true,
                                journalEntry: { select: { documentNumber: true, postedAt: true } },
                                reversalJournalEntryId: true,
                                reversalJournalEntry: { select: { documentNumber: true, postedAt: true } },
                                createdBy: true,
                                createdAt: true,
                                reversedBy: true,
                                reasonCode: true,
                                reasonDetail: true,
                            },
                        },
                    },
                    orderBy: { createdAt: 'asc' },
                },
                creditClearingLines: {
                    include: {
                        clearing: {
                            select: {
                                id: true,
                                clearingNumber: true,
                                clearingDate: true,
                                status: true,
                                journalEntryId: true,
                                journalEntry: { select: { documentNumber: true, postedAt: true } },
                                reversalJournalEntryId: true,
                                reversalJournalEntry: { select: { documentNumber: true, postedAt: true } },
                                createdBy: true,
                                createdAt: true,
                                reversedBy: true,
                                reasonCode: true,
                                reasonDetail: true,
                            },
                        },
                    },
                    orderBy: { createdAt: 'asc' },
                },
            },
        })
        if (!item) throw new NotFoundException('AR open item not found.')

        const settlementJournalIds = [...new Set(item.marketplaceSettlementAllocations.flatMap(({ settlement }) => [
            settlement.journalEntryId,
            settlement.reversalJournalEntryId,
        ]).filter((id): id is string => Boolean(id)))]
        const settlementJournals = settlementJournalIds.length
            ? await this.prisma.ficoJournalEntry.findMany({
                  where: { id: { in: settlementJournalIds }, companyId },
                  select: { id: true, documentNumber: true, status: true, postedAt: true },
              })
            : []
        const settlementJournalById = new Map(settlementJournals.map((journal) => [journal.id, journal]))

        const settlementByPaymentId = new Map(
            item.marketplaceSettlementAllocations
                .filter((allocation) => allocation.settlement.arPaymentId)
                .map((allocation) => [allocation.settlement.arPaymentId!, allocation.settlement]),
        )

        const events = [
            ...item.paymentAllocations.map((row) => ({
                kind: 'PAYMENT' as const,
                id: row.id,
                amount: money(row.amount).toString(),
                status: row.status,
                date: row.payment?.paymentDate ?? row.createdAt,
                reference: row.payment?.paymentNumber ?? null,
                reasonCode: row.payment?.paymentMethodCode === 'MARKETPLACE_SETTLEMENT'
                    ? 'MARKETPLACE_SETTLEMENT'
                    : 'CUSTOMER_PAYMENT',
                journalEntryId: row.payment?.journalEntryId ?? null,
                reversalJournalEntryId: row.payment?.reversalJournalEntryId ?? null,
                journalDocumentNumber: row.payment?.journalEntry?.documentNumber ?? null,
                reversalJournalDocumentNumber: row.payment?.reversalJournalEntry?.documentNumber ?? null,
                createdBy: row.payment?.createdBy ?? null,
                responsible: row.payment?.createdBy ? 'USER' : 'SYSTEM',
                reasonDetail: row.payment?.reversalReason ?? null,
                reversedBy: row.payment?.reversedBy ?? null,
                systemTimestamp: row.payment?.journalEntry?.postedAt ?? row.createdAt,
                triggerEvent: row.payment?.paymentMethodCode === 'MARKETPLACE_SETTLEMENT'
                    ? 'ExtPlatformMarketplaceSettlement'
                    : 'ARCollectionPosted',
                cashReceived: row.payment?.paymentMethodCode === 'MARKETPLACE_SETTLEMENT'
                    ? (() => {
                          const allocated = money(row.payment?.allocatedAmount)
                          return allocated.gt(0)
                              ? money(row.payment?.cashAmount).mul(money(row.amount)).div(allocated).toString()
                              : '0'
                      })()
                    : money(row.payment?.cashAmount ?? row.amount).toString(),
                grossClearedAmount: money(row.amount).toString(),
                settlement: row.payment?.paymentMethodCode === 'MARKETPLACE_SETTLEMENT'
                    ? (() => {
                          const settlement = settlementByPaymentId.get(row.payment.id)
                          if (!settlement) return null
                          const allocationAmount = money(row.amount)
                          const totalGross = money(settlement.grossReceivableAmount)
                          const totalAllocated = money(row.payment.allocatedAmount)
                          const cash = totalAllocated.gt(0)
                              ? money(row.payment.cashAmount).mul(allocationAmount).div(totalAllocated)
                              : new Decimal(0)
                          const deductions = totalGross.gt(0)
                              ? money(settlement.deductionTotal).mul(allocationAmount).div(totalGross)
                              : Decimal.max(allocationAmount.minus(cash), new Decimal(0))
                          return {
                              settlementNumber: settlement.settlementNumber,
                              settlementReference: settlement.referenceNumber,
                              settlementDate: settlement.settlementDate,
                              bankReconciliationStatus: settlement.bankReconciliationStatus,
                              bankStatementReference: settlement.bankStatementLine?.reference ?? settlement.bankStatementLine?.externalId ?? null,
                              bankStatementDate: settlement.bankStatementLine?.statementDate ?? null,
                              bankAccountCode: settlement.treasuryAccount.accountCode,
                              journalEntryId: settlement.journalEntryId,
                                    journalDocumentNumber: settlement.journalEntryId
                                        ? settlementJournalById.get(settlement.journalEntryId)?.documentNumber ?? null
                                        : null,
                              reversalJournalEntryId: settlement.reversalJournalEntryId,
                                    reversalJournalDocumentNumber: settlement.reversalJournalEntryId
                                        ? settlementJournalById.get(settlement.reversalJournalEntryId)?.documentNumber ?? null
                                        : null,
                              actualCashReceived: cash.toString(),
                              marketplaceDeductions: deductions.toString(),
                              totalClearedAmount: allocationAmount.toString(),
                          }
                      })()
                    : null,
            })),
            ...item.debitClearingLines.map((row) => ({
                kind: 'CLEARING' as const,
                role: 'DEBIT' as const,
                id: row.id,
                amount: money(row.amount).toString(),
                status: row.status,
                date: row.clearing?.clearingDate ?? row.createdAt,
                reference: row.clearing?.clearingNumber ?? null,
                reasonCode: row.clearing?.reasonCode ?? 'AUTHORIZED_ADJUSTMENT',
                reasonDetail: row.clearing?.reasonDetail ?? null,
                journalEntryId: row.clearing?.journalEntryId ?? null,
                journalDocumentNumber: row.clearing?.journalEntry?.documentNumber ?? null,
                reversalJournalEntryId: row.clearing?.reversalJournalEntryId ?? null,
                reversalJournalDocumentNumber: row.clearing?.reversalJournalEntry?.documentNumber ?? null,
                createdBy: row.clearing?.createdBy ?? null,
                responsible: row.clearing?.createdBy ? 'USER' : 'SYSTEM',
                systemTimestamp: row.clearing?.createdAt ?? row.createdAt,
                triggerEvent: row.clearing?.reasonCode === 'SALES_REVERSAL'
                    ? 'ExtPlatformSaleVoided'
                    : 'ARClearingPosted',
            })),
            ...item.creditClearingLines.map((row) => ({
                kind: 'CLEARING' as const,
                role: 'CREDIT' as const,
                id: row.id,
                amount: money(row.amount).toString(),
                status: row.status,
                date: row.clearing?.clearingDate ?? row.createdAt,
                reference: row.clearing?.clearingNumber ?? null,
                reasonCode: row.clearing?.reasonCode ?? 'AUTHORIZED_ADJUSTMENT',
                reasonDetail: row.clearing?.reasonDetail ?? null,
                journalEntryId: row.clearing?.journalEntryId ?? null,
                journalDocumentNumber: row.clearing?.journalEntry?.documentNumber ?? null,
                reversalJournalEntryId: row.clearing?.reversalJournalEntryId ?? null,
                reversalJournalDocumentNumber: row.clearing?.reversalJournalEntry?.documentNumber ?? null,
                createdBy: row.clearing?.createdBy ?? null,
                responsible: row.clearing?.createdBy ? 'USER' : 'SYSTEM',
                systemTimestamp: row.clearing?.createdAt ?? row.createdAt,
                triggerEvent: row.clearing?.reasonCode === 'SALES_REVERSAL'
                    ? 'ExtPlatformSaleVoided'
                    : 'ARClearingPosted',
            })),
        ].sort(
            (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
        )

        const [activePayments, feeDeductions, adjustmentDocuments] = await Promise.all([
            this.prisma.ficoArPaymentAllocation.findMany({
                where: {
                    openItemId: item.id,
                    status: 'CLEARED',
                    payment: { status: 'POSTED' },
                },
                select: {
                    amount: true,
                    payment: {
                        select: {
                            cashAmount: true,
                            allocatedAmount: true,
                            paymentMethodCode: true,
                        },
                    },
                },
            }),
            this.prisma.ficoArMarketplaceFeeDeduction.aggregate({
                where: { arDocumentId: item.documentId, status: 'APPLIED' },
                _sum: { amount: true },
            }),
            this.prisma.ficoArDocument.aggregate({
                where: {
                    referencedDocumentId: item.documentId,
                    status: 'POSTED',
                    documentType: { in: ['CREDIT_MEMO', 'WRITE_OFF', 'DEBIT_MEMO'] },
                },
                _sum: { receivableAmount: true },
            }),
        ])
        const actualCollectedAmount = activePayments
            .filter((row) => row.payment?.paymentMethodCode !== 'MARKETPLACE_SETTLEMENT')
            .reduce((sum, row) => {
                const allocated = money(row.payment?.allocatedAmount)
                return sum.plus(allocated.gt(0)
                    ? money(row.payment?.cashAmount).mul(money(row.amount)).div(allocated)
                    : new Decimal(0))
            }, new Decimal(0))
        const marketplacePayoutAmount = activePayments
            .filter((row) => row.payment?.paymentMethodCode === 'MARKETPLACE_SETTLEMENT')
            .reduce((sum, row) => {
                const allocated = money(row.payment?.allocatedAmount)
                return sum.plus(allocated.gt(0)
                    ? money(row.payment?.cashAmount).mul(money(row.amount)).div(allocated)
                    : new Decimal(0))
            }, new Decimal(0))
        const payoutWithheldAmount = activePayments
            .filter((row) => row.payment?.paymentMethodCode === 'MARKETPLACE_SETTLEMENT')
            .reduce((sum, row) => {
                const allocated = money(row.payment?.allocatedAmount)
                if (!allocated.gt(0)) return sum
                const amount = money(row.amount)
                const cashShare = money(row.payment?.cashAmount).mul(amount).div(allocated)
                return sum.plus(Decimal.max(amount.minus(cashShare), new Decimal(0)))
            }, new Decimal(0))

        return {
            openItem: {
                id: item.id,
                itemType: item.itemType,
                direction: item.direction,
                status: item.status,
                currencyCode: item.currencyCode,
                dueDate: item.dueDate,
                clearedAt: item.clearedAt,
                originalAmount: money(item.originalAmount).toString(),
                openAmount: money(item.openAmount).toString(),
                customer: item.customer,
                document: item.document,
            },
            traceability: {
                transactionNumber: item.document.sourceExtPlatformTransaction?.transactionNumber ?? null,
                revenueJournal: item.document.journalEntry,
                settlementJournals: item.marketplaceSettlementAllocations.map(({ settlement }) => ({
                    settlementId: settlement.id,
                    settlementNumber: settlement.settlementNumber,
                    settlementReference: settlement.referenceNumber,
                    settlementDate: settlement.settlementDate,
                    status: settlement.status,
                    journalEntryId: settlement.journalEntryId,
                    journalDocumentNumber: settlement.journalEntryId
                        ? settlementJournalById.get(settlement.journalEntryId)?.documentNumber ?? null
                        : null,
                    reversalJournalEntryId: settlement.reversalJournalEntryId,
                    reversalJournalDocumentNumber: settlement.reversalJournalEntryId
                        ? settlementJournalById.get(settlement.reversalJournalEntryId)?.documentNumber ?? null
                        : null,
                    bankReconciliationStatus: settlement.bankReconciliationStatus,
                    bankStatementReference: settlement.bankStatementLine?.reference ?? settlement.bankStatementLine?.externalId ?? null,
                    bankAccountCode: settlement.treasuryAccount.accountCode,
                    grossReceivableAmount: money(settlement.grossReceivableAmount).toString(),
                    actualCashReceived: money(settlement.netPayout).toString(),
                    marketplaceDeductions: money(settlement.deductionTotal).toString(),
                })),
                reversalJournal: item.document.reversalJournalEntry,
            },
            clearingDate: item.clearedAt,
            clearingReason: events.filter((event) => event.status === 'CLEARED').at(-1)?.reasonCode ?? item.document.reasonCode ?? null,
            balances: {
                originalReceivableAmount: money(item.originalAmount).toString(),
                outstandingReceivableAmount: money(item.openAmount).toString(),
                actualCollectedAmount: actualCollectedAmount.toString(),
                marketplacePayoutAmount: marketplacePayoutAmount.toString(),
                marketplaceFeeAmount: money(feeDeductions._sum.amount).plus(payoutWithheldAmount).toString(),
                reversedAmount: item.document.status === 'REVERSED'
                    ? money(item.document.receivableAmount).toString()
                    : '0',
                adjustedAmount: money(adjustmentDocuments._sum.receivableAmount).toString(),
                totalClearedAmount: money(item.originalAmount).minus(money(item.openAmount)).toString(),
            },
            events,
        }
    }

    async recalculateCreditExposure(companyId: string, customerId: string) {
        const openItems = await this.prisma.ficoArOpenItem.findMany({
            where: {
                companyId,
                customerId,
                status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
            },
        })
        let receivableExposure = new Decimal(0)
        let creditOffsets = new Decimal(0)
        for (const item of openItems) {
            const amount = money(item.openAmount)
            if (item.direction === 'DEBIT') {
                receivableExposure = receivableExposure.plus(amount)
            } else if (item.direction === 'CREDIT') {
                creditOffsets = creditOffsets.plus(amount)
            }
        }

        // Uninvoiced confirmed SD credit commitments — exclude orders already
        // represented by an AR document (invoice / POS charge) to avoid double count.
        const [linkedByOrder, linkedByInvoice] = await Promise.all([
            this.prisma.ficoArDocument.findMany({
                where: {
                    companyId,
                    customerId,
                    status: 'POSTED',
                    sourceSalesOrderId: { not: null },
                },
                select: { sourceSalesOrderId: true },
            }),
            this.prisma.ficoArDocument.findMany({
                where: {
                    companyId,
                    customerId,
                    status: 'POSTED',
                    sourceSalesInvoiceId: { not: null },
                },
                select: {
                    sourceSalesInvoice: { select: { salesOrderId: true } },
                },
            }),
        ])
        const postedOrderIds = new Set<string>()
        for (const row of linkedByOrder) {
            if (row.sourceSalesOrderId) postedOrderIds.add(row.sourceSalesOrderId)
        }
        for (const row of linkedByInvoice) {
            const orderId = row.sourceSalesInvoice?.salesOrderId
            if (orderId) postedOrderIds.add(orderId)
        }
        const commitments = await this.prisma.sdSalesOrder.findMany({
            where: {
                companyId,
                customerId,
                status: { in: ['CONFIRMED'] },
                paymentStatus: { notIn: ['Paid', 'Refunded', 'Cancelled'] },
                ...(postedOrderIds.size
                    ? { id: { notIn: [...postedOrderIds] } }
                    : {}),
            },
            select: {
                id: true,
                totalAmount: true,
                paymentReceived: true,
            },
        })
        let commitmentExposure = new Decimal(0)
        for (const order of commitments) {
            const remaining = money(order.totalAmount ?? 0).minus(
                money(order.paymentReceived ?? 0),
            )
            if (remaining.gt(0)) commitmentExposure = commitmentExposure.plus(remaining)
        }

        const exposure = Decimal.max(
            receivableExposure.minus(creditOffsets).plus(commitmentExposure),
            new Decimal(0),
        )
        const customer = await this.prisma.sdCustomer.findUnique({
            where: { id: customerId },
            select: { creditLimit: true },
        })
        const limit = money(customer?.creditLimit ?? 0)
        const companyAccount = await this.prisma.ficoCustomerCompanyAccount.findUnique({
            where: { customerId_companyId: { customerId, companyId } },
        })
        const configuredLimit = companyAccount?.creditLimit
            ? money(companyAccount.creditLimit)
            : limit
        await this.prisma.ficoArCreditProfile.upsert({
            where: { customerId_companyId: { customerId, companyId } },
            create: {
                customerId,
                companyId,
                creditLimit: configuredLimit,
                creditExposure: exposure,
                availableCredit: Decimal.max(
                    configuredLimit.minus(exposure),
                    new Decimal(0),
                ),
                lastRecalculatedAt: new Date(),
            },
            update: {
                creditLimit: configuredLimit,
                creditExposure: exposure,
                availableCredit: Decimal.max(
                    configuredLimit.minus(exposure),
                    new Decimal(0),
                ),
                lastRecalculatedAt: new Date(),
            },
        })
    }

    private clearingNeedsGlTransfer(
        debitByAccount: Map<string, Decimal>,
        creditByAccount: Map<string, Decimal>,
    ) {
        const glIds = new Set([
            ...debitByAccount.keys(),
            ...creditByAccount.keys(),
        ])
        for (const glId of glIds) {
            const debit = debitByAccount.get(glId) ?? new Decimal(0)
            const credit = creditByAccount.get(glId) ?? new Decimal(0)
            if (!debit.eq(credit)) return true
        }
        return false
    }

    private clearingIdempotencyKey(
        dto: CreateFicoArClearingDto,
        allocations: Array<{
            debitOpenItemId: string
            creditOpenItemId: string
            amount: Decimal
        }>,
    ) {
        if (dto.idempotencyKey?.trim()) {
            return `AR_CLEARING:${dto.companyId}:${dto.idempotencyKey.trim()}`
        }
        const signature = allocations
            .map(
                (allocation) =>
                    `${allocation.debitOpenItemId}:${allocation.creditOpenItemId}:${allocation.amount.toString()}`,
            )
            .sort()
            .join('|')
        return [
            'AR_CLEARING',
            dto.companyId,
            dto.customerId,
            dto.clearingDate,
            dto.reasonCode ?? 'AUTHORIZED_ADJUSTMENT',
            dto.reference?.trim() || '-',
            signature,
        ].join(':')
    }

    private assertClearingOpenItems(input: {
        openItems: Array<any>
        allocations: Array<{
            debitOpenItemId: string
            creditOpenItemId: string
            amount: Decimal
        }>
        companyId: string
        customerId: string
        currencyCode: string
    }) {
        const itemIds = new Set(
            input.allocations.flatMap((allocation) => [
                allocation.debitOpenItemId,
                allocation.creditOpenItemId,
            ]),
        )
        if (input.openItems.length !== itemIds.size) {
            throw new BadRequestException(
                'One or more AR clearing open items were not found.',
            )
        }
        const applied = this.clearingAmountsByItem(input.allocations)
        for (const allocation of input.allocations) {
            const debitItem = input.openItems.find(
                (item) => item.id === allocation.debitOpenItemId,
            )
            const creditItem = input.openItems.find(
                (item) => item.id === allocation.creditOpenItemId,
            )
            if (!debitItem || !creditItem) {
                throw new BadRequestException('AR clearing open item not found.')
            }
            if (
                debitItem.companyId !== input.companyId ||
                creditItem.companyId !== input.companyId ||
                debitItem.customerId !== input.customerId ||
                creditItem.customerId !== input.customerId
            ) {
                throw new BadRequestException(
                    'AR clearing items must belong to the requested customer and company.',
                )
            }
            if (debitItem.direction !== 'DEBIT' || creditItem.direction !== 'CREDIT') {
                throw new BadRequestException(
                    'AR clearing must pair a receivable (DEBIT) with a credit memo, advance, or unapplied receipt (CREDIT).',
                )
            }
            if (debitItem.itemType === 'MARKETPLACE_RECEIVABLE') {
                throw new BadRequestException(
                    'Marketplace receivables can only be cleared through Record Marketplace Payout. Ordinary AR clearing cannot replace marketplace settlement reconciliation.',
                )
            }
            if (
                !['OPEN', 'PARTIALLY_CLEARED'].includes(debitItem.status) ||
                !['OPEN', 'PARTIALLY_CLEARED'].includes(creditItem.status)
            ) {
                throw new BadRequestException(
                    'AR clearing item is not available for settlement.',
                )
            }
            if (
                debitItem.currencyCode !== input.currencyCode ||
                creditItem.currencyCode !== input.currencyCode
            ) {
                throw new BadRequestException(
                    'AR clearing items must use the requested currency.',
                )
            }
            if (debitItem.collectionBlocked || creditItem.collectionBlocked) {
                throw new BadRequestException(
                    'A collection-blocked AR item cannot be cleared.',
                )
            }
            if (
                !debitItem.reconciliationAccountId ||
                !creditItem.reconciliationAccountId
            ) {
                throw new BadRequestException(
                    'AR clearing requires reconciliation account snapshots on both open items.',
                )
            }
            if (
                debitItem.document?.status === 'REVERSED' ||
                creditItem.document?.status === 'REVERSED'
            ) {
                throw new BadRequestException(
                    'Reversed AR documents cannot be cleared.',
                )
            }
        }
        for (const item of input.openItems) {
            const clearingAmount = applied.get(item.id) ?? new Decimal(0)
            if (!clearingAmount.gt(0) || clearingAmount.gt(money(item.openAmount))) {
                throw new BadRequestException(
                    'AR clearing allocation exceeds an open-item remaining amount.',
                )
            }
        }
    }

    private clearingAmountsByItem(
        allocations: Array<{
            debitOpenItemId: string
            creditOpenItemId: string
            amount: Decimal
        }>,
    ) {
        const result = new Map<string, Decimal>()
        for (const allocation of allocations) {
            for (const id of [
                allocation.debitOpenItemId,
                allocation.creditOpenItemId,
            ]) {
                result.set(
                    id,
                    (result.get(id) ?? new Decimal(0)).plus(allocation.amount),
                )
            }
        }
        return result
    }

    private async lockAndLoadOpenItemIds(
        tx: Prisma.TransactionClient,
        openItemIds: string[],
    ) {
        for (const openItemId of [...new Set(openItemIds)]) {
            await tx.$queryRaw`
                SELECT id FROM fico_ar_open_items
                WHERE id = ${openItemId}
                FOR UPDATE
            `
        }
        return tx.ficoArOpenItem.findMany({
            where: { id: { in: openItemIds } },
            include: { document: true },
        })
    }

    private arOpenItemStatusFromBalance(
        originalAmount: Decimal,
        openAmount: Decimal,
    ) {
        if (openAmount.lte(MONEY_TOLERANCE)) return 'CLEARED'
        if (openAmount.plus(MONEY_TOLERANCE).lt(originalAmount)) {
            return 'PARTIALLY_CLEARED'
        }
        return 'OPEN'
    }

    private async syncOpenItemBalanceFromSettlements(
        tx: Prisma.TransactionClient,
        input: {
            openItemId: string
            originalAmount: Decimal | Prisma.Decimal | number | string
            clearingDate?: Date | null
        },
    ) {
        const original = money(input.originalAmount)
        const [paymentRows, debitClearings, creditClearings] = await Promise.all([
            tx.ficoArPaymentAllocation.findMany({
                where: {
                    openItemId: input.openItemId,
                    status: { in: ['CLEARED', 'POSTED', 'ALLOCATED'] },
                },
                select: { amount: true, status: true },
            }),
            tx.ficoArClearingLine.findMany({
                where: {
                    debitOpenItemId: input.openItemId,
                    status: 'CLEARED',
                },
                select: { amount: true },
            }),
            tx.ficoArClearingLine.findMany({
                where: {
                    creditOpenItemId: input.openItemId,
                    status: 'CLEARED',
                },
                select: { amount: true },
            }),
        ])
        const allocatedPayments = paymentRows
            .filter((row) => row.status !== 'REVERSED')
            .reduce((sum, row) => sum.plus(money(row.amount)), new Decimal(0))
        const allocatedClearings = [...debitClearings, ...creditClearings].reduce(
            (sum, row) => sum.plus(money(row.amount)),
            new Decimal(0),
        )
        const nextAmount = original
            .minus(allocatedPayments)
            .minus(allocatedClearings)
        if (nextAmount.lt(-MONEY_TOLERANCE)) {
            throw new ConflictException(
                'AR open-item settlements exceed the original receivable / credit amount.',
            )
        }
        const safeAmount = nextAmount.lt(0) ? new Decimal(0) : nextAmount
        const status = this.arOpenItemStatusFromBalance(original, safeAmount)
        await tx.ficoArOpenItem.update({
            where: { id: input.openItemId },
            data: {
                openAmount: safeAmount,
                settledAmount: Decimal.max(original.minus(safeAmount), new Decimal(0)),
                status,
                clearedAt:
                    status === 'CLEARED'
                        ? (input.clearingDate ?? new Date())
                        : null,
            },
        })
        return { openAmount: safeAmount, status }
    }

    private async resolveCustomerReconciliation(input: {
        companyId: string
        customerId: string
        postingDate: Date
        currencyCode: string
    }) {
        const companyAccount = await this.prisma.ficoCustomerCompanyAccount.findUnique({
            where: {
                customerId_companyId: {
                    customerId: input.customerId,
                    companyId: input.companyId,
                },
            },
        })
        if (companyAccount?.reconciliationAccountId) {
            const account = await this.prisma.ficoGlAccount.findUnique({
                where: { id: companyAccount.reconciliationAccountId },
                select: { id: true, accountCode: true },
            })
            if (account) return { glAccountId: account.id, accountCode: account.accountCode }
        }
        const defaults = await loadCompanyGlDefaults(this.prisma, input.companyId)
        const companyReceivable = companyDefaultForSdRole(
            defaults,
            'ACCOUNTS_RECEIVABLE',
        )
        if (companyReceivable) {
            const account = await this.prisma.ficoGlAccount.findUnique({
                where: { id: companyReceivable },
                select: { id: true, accountCode: true },
            })
            if (account) {
                return { glAccountId: account.id, accountCode: account.accountCode }
            }
        }
        try {
            const line = await this.resolveRuleLine({
                companyId: input.companyId,
                postingDate: input.postingDate,
                currencyCode: input.currencyCode,
                key: 'CUSTOMER_RECON',
                side: 'DEBIT',
            })
            return { glAccountId: line.glAccountId, accountCode: line.accountCode }
        } catch {
            if (companyReceivable) {
                const account = await this.prisma.ficoGlAccount.findUnique({
                    where: { id: companyReceivable },
                    select: { id: true, accountCode: true },
                })
                if (account) {
                    return {
                        glAccountId: account.id,
                        accountCode: account.accountCode,
                    }
                }
            }
            throw new BadRequestException(
                'No customer reconciliation (A/R) account is configured for this company.',
            )
        }
    }

    private async resolveRuleLineWithFallbacks(input: {
        companyId: string
        postingDate: Date
        currencyCode: string
        keys: string[]
        side: 'DEBIT' | 'CREDIT'
    }) {
        const errors: string[] = []
        for (const key of input.keys) {
            try {
                return await this.resolveRuleLine({
                    companyId: input.companyId,
                    postingDate: input.postingDate,
                    currencyCode: input.currencyCode,
                    key,
                    side: input.side,
                })
            } catch (error) {
                errors.push(
                    error instanceof Error ? error.message : `Failed key ${key}`,
                )
            }
        }
        throw new BadRequestException(
            `Unable to resolve ${input.side} account from keys [${input.keys.join(', ')}]. ${errors[0] ?? ''}`,
        )
    }

    private async resolveRuleLine(input: {
        companyId: string
        postingDate: Date
        currencyCode: string
        key: string
        side: 'DEBIT' | 'CREDIT'
    }) {
        const resolved = await this.accountResolution.resolveDetermination({
            companyId: input.companyId,
            sourceModule: 'SD',
            postingDate: input.postingDate,
            currencyCode: input.currencyCode,
            transactionKey: input.key,
            dimensions: {},
        })
        const lines =
            input.side === 'DEBIT'
                ? resolved.resolution.debitLines
                : resolved.resolution.creditLines
        const hit = lines[0]
        if (hit?.glAccountId) {
            return { glAccountId: hit.glAccountId, accountCode: hit.accountCode ?? '' }
        }
        if (resolved.glAccountId) {
            const account = await this.prisma.ficoGlAccount.findUnique({
                where: { id: resolved.glAccountId },
                select: { accountCode: true },
            })
            return {
                glAccountId: resolved.glAccountId,
                accountCode: account?.accountCode ?? resolved.glAccountCode ?? '',
            }
        }
        const defaults = await loadCompanyGlDefaults(this.prisma, input.companyId)
        if (input.key === 'CUSTOMER_RECON' || input.key === 'ACCOUNTS_RECEIVABLE') {
            const fallback = companyDefaultForSdRole(defaults, 'ACCOUNTS_RECEIVABLE')
            if (fallback) {
                const account = await this.prisma.ficoGlAccount.findUnique({
                    where: { id: fallback },
                    select: { accountCode: true },
                })
                return { glAccountId: fallback, accountCode: account?.accountCode ?? '' }
            }
        }
        throw new BadRequestException(
            `No ${input.side} account for transaction key ${input.key}.`,
        )
    }
}
