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
import {
    CreateFicoApAdjustmentDto,
    CreateFicoApClearingDto,
    CreateFicoApDirectInvoiceDto,
    CreateFicoApHistoricalBalanceDto,
    CreateFicoApHistoricalMigrationRunDto,
    CreateFicoApPaymentDto,
    ChangeFicoApDueDateDto,
    FicoApClearingQueryDto,
    FicoApDashboardQueryDto,
    FicoApDocumentQueryDto,
    FicoApOpenItemQueryDto,
    FicoApPaymentQueryDto,
    FicoApStatementQueryDto,
    ReverseFicoApDocumentDto,
    SetFicoApPaymentBlockDto,
    UpsertSupplierBankApprovalDto,
    UpsertSupplierCompanyAccountDto,
} from './dto/fico-accounts-payable.dto'
import { FicoAccountResolutionService } from './fico-account-resolution.service'
import { FicoCompanyAccessService } from './fico-company-access.service'
import { FicoJournalService } from './fico-journal.service'
import { FicoPostingValidationService } from './fico-posting-validation.service'
import { FicoTaxCalculationService } from './fico-tax-calculation.service'
import { FicoGrIrOpenItemService } from './fico-grir-open-item.service'
import { FicoTreasuryPaymentResolutionService } from './fico-treasury-payment-resolution.service'
import {
    apPaymentDisbursementTransactionKey,
    apPaymentSettlementPattern,
    apPaymentUsesBankClearing,
} from './fico-ap-payment-method.policy'
import {
    apDeriveOpenAmount,
    apOpenItemStatusFromBalance,
    parseApOpenItemStatusFilter,
    resolveApAllocationMode,
} from './fico-ap-open-item-balance'
import {
    listApAdjustmentReasons,
    resolveApAdjustmentReason,
    resolveApMemoOrigin,
    type ApAdjustmentReasonDefinition,
    type ApMemoOrigin,
    type ApOffsetRoute,
} from './fico-ap-adjustment.policy'

type Actor = AuthRequestUser | undefined

type ApTermsLike = {
    id?: string
    code?: string | null
    kind?: string | null
    dueDays: number
    baselineMethod?: string | null
    calendarRule?: string | null
    discountDays?: number | null
    discountPercent?: Decimal | number | string | null
    effectiveFrom?: Date | null
    installmentRules?: unknown
}

type ApPostingResult = {
    created: boolean
    duplicate: boolean
    journalEntryId?: string
}

const MONEY_TOLERANCE = new Decimal('0.01')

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

function cleanOptional(value: string | null | undefined) {
    if (value === undefined) return undefined
    const text = value?.trim()
    return text ? text : null
}

/** AP reference payloads never expose full bank numbers; MM master owns the sensitive value. */
function maskBankAccountNumber(value?: string | null): string | null {
    if (!value) return null
    const text = value.trim()
    if (text.length <= 4) return '****'
    return `****${text.slice(-4)}`
}

function isNoRuleError(error: unknown) {
    if (!(error instanceof BadRequestException)) return false
    const text =
        typeof error.message === 'string'
            ? error.message
            : Array.isArray((error as any).getResponse?.()?.message)
              ? (error as any).getResponse().message.join(' ')
              : String((error as any).getResponse?.()?.message ?? error.message)
    return (
        text.includes('No approved, active and effective') ||
        (text.includes('No active') && text.includes('account mapping'))
    )
}

@Injectable()
export class FicoAccountsPayableService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
        private readonly accountResolution: FicoAccountResolutionService,
        private readonly postingValidation: FicoPostingValidationService,
        private readonly journal: FicoJournalService,
        private readonly taxCalculation: FicoTaxCalculationService,
        private readonly grirOpenItems: FicoGrIrOpenItemService,
        private readonly treasuryPaymentResolution: FicoTreasuryPaymentResolutionService,
    ) {}

    supportsAccountingPayload(payload: MmAccountingDispatchPayload) {
        return payload.eventType === 'SupplierInvoiceMatched'
    }

    /**
     * System-facing bridge used by the FICO accounting-event processor. It only
     * reads the approved MM invoice; all financial records are FICO-owned and
     * are persisted inside `FicoJournalService.postAutomaticJournal`.
     */
    async postMatchedSupplierInvoice(
        payload: MmAccountingDispatchPayload,
    ): Promise<ApPostingResult> {
        if (!this.supportsAccountingPayload(payload)) {
            throw new BadRequestException(
                `Unsupported AP accounting event ${payload.eventType}.`,
            )
        }

        const invoice = await this.prisma.mmSupplierInvoice.findUnique({
            where: { id: payload.documentId },
            include: {
                supplier: { include: { paymentTerms: true } },
                currency: true,
                taxCode: true,
                withholdingTaxCode: true,
                exceptions: true,
                lines: {
                    include: {
                        purchaseOrderLine: {
                            select: {
                                id: true,
                                costCenterId: true,
                                projectId: true,
                            },
                        },
                        receipts: {
                            include: {
                                goodsReceiptLine: {
                                    select: {
                                        id: true,
                                        unitCost: true,
                                        quantity: true,
                                        totalCost: true,
                                        receipt: {
                                            select: {
                                                postingDate: true,
                                                documentDate: true,
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                    orderBy: { lineNumber: 'asc' },
                },
            },
        })
        if (!invoice) {
            throw new NotFoundException('Supplier invoice source document not found.')
        }
        if (invoice.companyId !== payload.companyId) {
            throw new BadRequestException(
                'Supplier invoice company does not match the accounting event.',
            )
        }
        if (!invoice.approvedAt || !invoice.approvedBy) {
            throw new BadRequestException(
                'Supplier invoice must be approved before Accounts Payable posting.',
            )
        }
        if (!invoice.paymentEligible) {
            throw new BadRequestException(
                'Supplier invoice is not payment-eligible and cannot be posted to Accounts Payable.',
            )
        }
        const matchOk =
            ['MATCHED', 'PARTIALLY_MATCHED'].includes(invoice.status) ||
            ['MATCHED', 'PARTIALLY_MATCHED', 'EXCEPTION_APPROVED'].includes(
                invoice.matchingStatus ?? '',
            )
        const lifecycleOk = ['APPROVED', 'POSTED'].includes(
            invoice.lifecycleStatus ?? '',
        )
        if (!matchOk && !lifecycleOk) {
            throw new BadRequestException(
                `Supplier invoice status ${invoice.lifecycleStatus ?? invoice.status} cannot be posted to Accounts Payable.`,
            )
        }
        if (invoice.postingStatus === 'POSTED' || invoice.lifecycleStatus === 'POSTED') {
            const posted = await this.prisma.ficoApDocument.findUnique({
                where: { sourceSupplierInvoiceId: invoice.id },
                select: { journalEntryId: true, status: true },
            })
            if (posted?.journalEntryId && posted.status !== 'REVERSED') {
                return {
                    created: false,
                    duplicate: true,
                    journalEntryId: posted.journalEntryId,
                }
            }
        }

        await this.assertUniqueSupplierInvoiceReference(
            invoice.companyId,
            invoice.supplierId,
            invoice.invoiceNumber,
            invoice.id,
        )

        const existing = await this.prisma.ficoApDocument.findUnique({
            where: { sourceSupplierInvoiceId: invoice.id },
            select: { id: true, status: true, journalEntryId: true },
        })
        if (existing) {
            if (existing.status === 'REVERSED') {
                throw new BadRequestException(
                    'The AP document for this supplier invoice was reversed; create a new supplier invoice to repost.',
                )
            }
            return {
                created: false,
                duplicate: true,
                journalEntryId: existing.journalEntryId,
            }
        }

        const postingDate = day(invoice.postingDate ?? invoice.invoiceDate)
        const documentDate = day(invoice.invoiceDate)
        const baselineDate = day(invoice.baselineDate ?? invoice.invoiceDate)
        const companyAccount = await this.prisma.ficoSupplierCompanyAccount.findUnique({
            where: {
                supplierId_companyId: {
                    supplierId: invoice.supplierId,
                    companyId: invoice.companyId,
                },
            },
            include: { paymentTerms: true },
        })
        if (companyAccount?.status !== undefined && companyAccount.status !== 'ACTIVE') {
            throw new BadRequestException(
                'Supplier accounting master is inactive for this company.',
            )
        }
        if (companyAccount?.postingBlocked) {
            throw new BadRequestException(
                'Supplier accounting master has a posting block for this company.',
            )
        }

        const currencyCode = await this.resolveInvoiceCurrency({
            invoice,
            payload,
        })
        this.assertSupplierTransactionCurrency(companyAccount, currencyCode)
        const supplierAccountGroup =
            companyAccount?.supplierAccountGroup?.trim() || 'STANDARD'
        const reconciliation = await this.resolveReconciliationAccount({
            companyId: invoice.companyId,
            currencyCode,
            postingDate,
            supplierAccountGroup,
            configuredAccountId: companyAccount?.reconciliationAccountId ?? null,
        })

        const grossAmount = money(invoice.totalAmount)
        if (!grossAmount.gt(0)) {
            throw new BadRequestException(
                'Supplier invoice total must be greater than zero before AP posting.',
            )
        }

        const taxCodeId = invoice.taxCodeId ?? companyAccount?.defaultPurchaseTaxCodeId ?? null
        const tax = await this.resolvePurchaseTax({
            taxCodeId,
            companyId: invoice.companyId,
            postingDate,
            currencyCode,
            grossAmount,
            sourceTaxAmount: money(invoice.taxAmount),
        })
        const withholdingTaxCodeId =
            invoice.withholdingTaxCodeId ?? companyAccount?.withholdingTaxCodeId ?? null
        const withholding = await this.resolveWithholdingTax({
            taxCodeId: withholdingTaxCodeId,
            companyId: invoice.companyId,
            postingDate,
            currencyCode,
            taxableAmount: grossAmount,
        })

        const netAmount = tax.netAmount
        const taxAmount = tax.taxAmount
        const withholdingAmount = withholding.taxAmount
        const liabilityAmount = grossAmount.minus(withholdingAmount)
        if (!liabilityAmount.gt(0)) {
            throw new BadRequestException(
                'Withholding tax cannot fully consume a supplier invoice liability.',
            )
        }

        const matchingMode = String(invoice.matchingMode ?? 'THREE_WAY').toUpperCase()
        const invoiceType = String(invoice.invoiceType ?? 'PO_BASED').toUpperCase()
        const grirAllocations = this.buildGrIrAllocations(invoice.lines)
        const expenseStyleTypes = new Set([
            'SERVICE',
            'EXPENSE',
            'ASSET',
            'FREIGHT',
        ])
        const usesGrIrClearing =
            matchingMode === 'THREE_WAY' &&
            grirAllocations.length > 0 &&
            !expenseStyleTypes.has(invoiceType)

        if (matchingMode === 'THREE_WAY' && !usesGrIrClearing && !expenseStyleTypes.has(invoiceType)) {
            throw new BadRequestException(
                'Three-way matched supplier invoices require goods receipt allocations before Accounts Payable posting. Do not post GR/IR clearing without a corresponding receipt accrual.',
            )
        }

        const lineDimensions = this.resolveMatchedInvoiceDimensions(invoice)
        const lines: Array<{
            glAccountId: string
            debit: Decimal
            credit: Decimal
            description: string
            branchId?: string | null
            costCenterId?: string | null
            profitCenterId?: string | null
            materialId?: string | null
            sourceDocumentLineId?: string | null
        }> = []

        if (usesGrIrClearing) {
            const grir = await this.resolveSingleRuleLine({
                companyId: invoice.companyId,
                postingDate,
                currencyCode,
                transactionKeyCode: 'SUPPLIER_INVOICE',
                transactionType: 'SUPPLIER_INVOICE',
                side: 'DEBIT',
                supplierAccountGroup,
                purpose: 'supplier invoice GR/IR clearing',
                documentReference: invoice.invoiceNumber,
            })
            const grirClearingAmount = grirAllocations
                .reduce((sum, item) => sum.plus(item.allocatedAmount), new Decimal(0))
                .toDecimalPlaces(4)
            const varianceAmount = netAmount.minus(grirClearingAmount).toDecimalPlaces(4)

            if (grirClearingAmount.gt(0)) {
                lines.push({
                    glAccountId: grir.glAccountId,
                    debit: grirClearingAmount,
                    credit: new Decimal(0),
                    description: 'GR/IR clearing from approved supplier invoice',
                    ...lineDimensions,
                })
            }
            if (varianceAmount.abs().gt(new Decimal('0.0001'))) {
                const ppv = await this.resolveSingleRuleLine({
                    companyId: invoice.companyId,
                    postingDate,
                    currencyCode,
                    transactionKeyCode: 'PURCHASE_VARIANCE',
                    transactionType: 'PURCHASE_VARIANCE',
                    side: varianceAmount.gt(0) ? 'DEBIT' : 'CREDIT',
                    supplierAccountGroup,
                    purpose: 'supplier invoice price variance',
                    documentReference: invoice.invoiceNumber,
                })
                lines.push({
                    glAccountId: ppv.glAccountId,
                    debit: varianceAmount.gt(0) ? varianceAmount : new Decimal(0),
                    credit: varianceAmount.gt(0) ? new Decimal(0) : varianceAmount.abs(),
                    description: 'Purchase price variance vs goods receipt cost',
                    ...lineDimensions,
                })
            }
        } else {
            // TWO_WAY / service / expense / asset / freight without prior accrual:
            // expense-only route (Phase 07.8). Never invent GR/IR clearing.
            const expense = await this.resolveSingleRuleLine({
                companyId: invoice.companyId,
                postingDate,
                currencyCode,
                transactionKeyCode: 'PURCHASE_EXPENSE',
                transactionType: 'SUPPLIER_INVOICE',
                side: 'DEBIT',
                supplierAccountGroup,
                purpose:
                    matchingMode === 'TWO_WAY'
                        ? 'two-way / service supplier invoice expense'
                        : 'supplier invoice expense without GR/IR accrual',
                documentReference: invoice.invoiceNumber,
            })
            lines.push({
                glAccountId: expense.glAccountId,
                debit: netAmount,
                credit: new Decimal(0),
                description:
                    matchingMode === 'TWO_WAY'
                        ? 'Service / two-way supplier invoice expense'
                        : 'Supplier invoice expense (no GR/IR accrual)',
                ...lineDimensions,
            })
        }

        if (taxAmount.gt(0)) {
            if (!tax.glAccountId) {
                throw new BadRequestException(
                    'The configured purchase tax code has no posting G/L account.',
                )
            }
            lines.push({
                glAccountId: tax.glAccountId,
                debit: taxAmount,
                credit: new Decimal(0),
                description: tax.isRecoverable
                    ? 'Recoverable input tax'
                    : 'Non-recoverable purchase tax',
                branchId: lineDimensions.branchId,
            })
        }
        lines.push({
            glAccountId: reconciliation.glAccountId,
            debit: new Decimal(0),
            credit: liabilityAmount,
            description: 'Supplier reconciliation liability',
            branchId: lineDimensions.branchId,
        })
        if (withholdingAmount.gt(0)) {
            if (!withholding.glAccountId) {
                throw new BadRequestException(
                    'The configured withholding tax code has no payable G/L account.',
                )
            }
            lines.push({
                glAccountId: withholding.glAccountId,
                debit: new Decimal(0),
                credit: withholdingAmount,
                description: 'Withholding tax payable',
                branchId: lineDimensions.branchId,
            })
        }

        const appliedTerms = companyAccount?.paymentTerms ?? invoice.supplier.paymentTerms
        const goodsReceiptDate =
            invoice.lines
                .flatMap((line) => line.receipts ?? [])
                .map((receipt) => receipt.goodsReceiptLine?.receipt)
                .filter(
                    (receipt): receipt is { postingDate: Date; documentDate: Date } =>
                        Boolean(receipt),
                )
                .map((receipt) => receipt.postingDate)
                .sort((a, b) => a.getTime() - b.getTime())[0] ?? null
        const resolvedDueDate = this.resolveDueDate({
            terms: appliedTerms,
            baselineDate,
            postingDate: invoice.postingDate ?? null,
            goodsReceiptDate,
            explicitDueDate: invoice.dueDate ?? null,
        })
        const dueDate = resolvedDueDate.dueDate
        const snapshotReady = await this.hasDueDateSnapshot()
        const paymentBlocked =
            invoice.paymentBlocked ||
            companyAccount?.paymentBlocked === true ||
            invoice.exceptions.some((exception) => exception.paymentBlocked)

        const result = await this.journal.postAutomaticJournal({
            companyId: invoice.companyId,
            documentType: 'SUPPLIER_INVOICE',
            documentDate,
            postingDate,
            currencyCode,
            sourceModule: 'AP',
            sourceDocumentType: 'MM_SUPPLIER_INVOICE',
            sourceDocumentId: invoice.id,
            sourceEventId: payload.sourceEventId ?? null,
            sourceTransactionId:
                typeof payload.sourceTransactionId === 'string'
                    ? payload.sourceTransactionId
                    : null,
            mmAccountingEventId: payload.mmAccountingEventId ?? null,
            supplierId: invoice.supplierId,
            idempotencyKey:
                payload.idempotencyKey ??
                `SupplierInvoiceMatched:SUPPLIER_INVOICE:${invoice.id}`,
            sourcePostingKey:
                payload.idempotencyKey ??
                `SupplierInvoiceMatched:SUPPLIER_INVOICE:${invoice.id}`,
            description: `Supplier invoice ${invoice.invoiceNumber}`,
            reference: invoice.invoiceNumber,
            lines,
            metadata: {
                apDocumentType: 'INVOICE',
                supplierInvoiceId: invoice.id,
                supplierInvoiceNumber: invoice.invoiceNumber,
                purchaseOrderId: invoice.purchaseOrderId,
                matchingMode,
                invoiceType,
                accountingRoute: usesGrIrClearing ? 'GRIR_CLEARING' : 'PURCHASE_EXPENSE',
                reconciliationAccountId: reconciliation.glAccountId,
                reconciliationAccountCode: reconciliation.accountCode,
                taxCodeId: tax.taxCodeId,
                withholdingTaxCodeId: withholding.taxCodeId,
                sourceAccountingEventId: payload.mmAccountingEventId ?? null,
            },
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            subledgerPosting: 'AP',
            afterPersist: async (tx, journal) => {
                const document = await tx.ficoApDocument.create({
                    data: {
                        companyId: invoice.companyId,
                        supplierId: invoice.supplierId,
                        supplierCompanyAccountId: companyAccount?.id ?? null,
                        sourceSupplierInvoiceId: invoice.id,
                        journalEntryId: journal.id,
                        documentType: 'INVOICE',
                        status: 'POSTED',
                        referenceNumber: invoice.invoiceNumber,
                        documentDate,
                        postingDate,
                        baselineDate,
                        dueDate,
                        ...(snapshotReady
                            ? {
                                  paymentTermsId: appliedTerms?.id ?? null,
                                  paymentTermsCode: appliedTerms?.code ?? null,
                                  paymentTermsSnapshot: this.termsSnapshot(appliedTerms),
                                  baselineMethod: resolvedDueDate.baselineMethod,
                              }
                            : {}),
                        currencyCode,
                        netAmount,
                        taxAmount,
                        withholdingAmount,
                        grossAmount,
                        liabilityAmount,
                        reconciliationAccountId: reconciliation.glAccountId,
                        reconciliationAccountCode: reconciliation.accountCode,
                        taxCodeId: tax.taxCodeId,
                        withholdingTaxCodeId: withholding.taxCodeId,
                        paymentBlocked,
                        createdBy: invoice.approvedBy ?? null,
                    },
                })
                await tx.ficoApOpenItem.create({
                    data: {
                        companyId: invoice.companyId,
                        branchId: invoice.branchId ?? null,
                        supplierId: invoice.supplierId,
                        documentId: document.id,
                        reconciliationAccountId: reconciliation.glAccountId,
                        itemType: 'INVOICE',
                        direction: 'CREDIT',
                        originalAmount: liabilityAmount,
                        openAmount: liabilityAmount,
                        currencyCode,
                        baselineDate,
                        dueDate,
                        paymentBlocked,
                        status: 'OPEN',
                    },
                })
                if (usesGrIrClearing && grirAllocations.length) {
                    await tx.ficoApGrIrAllocation.createMany({
                        data: grirAllocations.map((allocation) => ({
                            documentId: document.id,
                            invoiceLineId: allocation.invoiceLineId,
                            goodsReceiptLineId: allocation.goodsReceiptLineId,
                            allocatedQuantity: allocation.allocatedQuantity,
                            allocatedAmount: allocation.allocatedAmount,
                        })),
                    })
                    const missingGrirLines =
                        await this.grirOpenItems.applyInvoiceAllocations(tx, {
                            allocations: grirAllocations,
                            journalEntryId: journal.id,
                        })
                    if (missingGrirLines?.length) {
                        throw new BadRequestException(
                            `Cannot post invoice: GR/IR open item missing or reversed for ${missingGrirLines.length} receipt line(s). Run GR/IR sync or backfill first.`,
                        )
                    }
                }
                await tx.ficoAccountingAuditLog.create({
                    data: {
                        companyId: invoice.companyId,
                        actorId: invoice.approvedBy ?? null,
                        action: 'AP_INVOICE_POST',
                        entityType: 'FicoApDocument',
                        entityId: document.id,
                        newValues: {
                            invoiceId: invoice.id,
                            invoiceNumber: invoice.invoiceNumber,
                            journalEntryId: journal.id,
                            liabilityAmount: liabilityAmount.toString(),
                            dueDate: dueDate.toISOString().slice(0, 10),
                        },
                        metadata: {
                            sourceAccountingEventId: payload.mmAccountingEventId ?? null,
                            grirAllocationCount: grirAllocations.length,
                        },
                    },
                })
                // Keep MM invoice status dimensions aligned after financial posting.
                await tx.mmSupplierInvoice.update({
                    where: { id: invoice.id },
                    data: {
                        status: 'POSTED',
                        lifecycleStatus: 'POSTED',
                        postingStatus: 'POSTED',
                        settlementStatus: 'OPEN',
                        postedBy: invoice.approvedBy ?? null,
                        postedAt: new Date(),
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

    async upsertSupplierCompanyAccount(
        supplierId: string,
        dto: UpsertSupplierCompanyAccountDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const supplier = await this.prisma.mmSupplier.findFirst({
            where: { id: supplierId, deletedAt: null },
            select: { id: true },
        })
        if (!supplier) throw new NotFoundException('Supplier not found.')
        const enriched = await this.hasApFinancialFields()

        const reconciliationAccountId = cleanOptional(dto.reconciliationAccountId)
        if (reconciliationAccountId) {
            await this.assertSupplierReconciliationAccount({
                companyId: dto.companyId,
                glAccountId: reconciliationAccountId,
                postingDate: new Date(),
                currencyCode: dto.transactionCurrencyCode ?? undefined,
            })
        }
        await this.assertPaymentTerms(dto.paymentTermsId)
        await this.assertTaxCodeForCompany(
            dto.defaultPurchaseTaxCodeId,
            dto.companyId,
            'purchase',
        )
        await this.assertTaxCodeForCompany(
            dto.withholdingTaxCodeId,
            dto.companyId,
            'withholding',
        )
        const alternativePayeeSupplierId = cleanOptional(dto.alternativePayeeSupplierId)
        if (alternativePayeeSupplierId) {
            const alternative = await this.prisma.mmSupplier.findFirst({
                where: { id: alternativePayeeSupplierId, deletedAt: null },
                select: { id: true },
            })
            if (!alternative) throw new BadRequestException('Alternative payee supplier not found.')
        }
        if (dto.alternativePayeeAuthorized && !alternativePayeeSupplierId) {
            throw new BadRequestException(
                'An alternative payee cannot be authorized without a supplier.',
            )
        }

        const existing = await this.prisma.ficoSupplierCompanyAccount.findUnique({
            where: { supplierId_companyId: { supplierId, companyId: dto.companyId } },
            select: { id: true },
        })
        const now = new Date()
        const data = {
            supplierAccountGroup:
                dto.supplierAccountGroup?.trim().toUpperCase() || undefined,
            reconciliationAccountId,
            paymentTermsId: cleanOptional(dto.paymentTermsId),
            defaultPaymentMethodCode: cleanOptional(dto.defaultPaymentMethodCode),
            transactionCurrencyCode:
                dto.transactionCurrencyCode === undefined
                    ? undefined
                    : cleanOptional(dto.transactionCurrencyCode)?.toUpperCase() ?? null,
            defaultPurchaseTaxCodeId: cleanOptional(dto.defaultPurchaseTaxCodeId),
            withholdingTaxCodeId: cleanOptional(dto.withholdingTaxCodeId),
            taxIdentificationNumber: cleanOptional(dto.taxIdentificationNumber),
            taxClassification: cleanOptional(dto.taxClassification),
            invoiceToleranceAmount:
                dto.invoiceToleranceAmount === undefined
                    ? undefined
                    : dto.invoiceToleranceAmount === null
                      ? null
                      : new Decimal(dto.invoiceToleranceAmount),
            invoiceTolerancePercent:
                dto.invoiceTolerancePercent === undefined
                    ? undefined
                    : dto.invoiceTolerancePercent === null
                      ? null
                      : new Decimal(dto.invoiceTolerancePercent),
            ...(enriched
                ? {
                      invoiceToleranceGroup: cleanOptional(dto.invoiceToleranceGroup),
                      vatApplicable: dto.vatApplicable,
                      financialClassification: cleanOptional(dto.financialClassification),
                  }
                : {}),
            postingBlocked: dto.postingBlocked,
            paymentBlocked: dto.paymentBlocked,
            alternativePayeeSupplierId,
            alternativePayeeAuthorized: dto.alternativePayeeAuthorized,
            alternativePayeeAuthorizedBy:
                dto.alternativePayeeAuthorized === true ? user?.id ?? null : undefined,
            alternativePayeeAuthorizedAt:
                dto.alternativePayeeAuthorized === true ? now : undefined,
            status: dto.status,
            updatedBy: user?.id ?? null,
        }

        const account = await this.prisma.$transaction(async (tx) => {
            const row = await tx.ficoSupplierCompanyAccount.upsert({
                where: { supplierId_companyId: { supplierId, companyId: dto.companyId } },
                create: {
                    supplierId,
                    companyId: dto.companyId,
                    supplierAccountGroup:
                        data.supplierAccountGroup ?? 'STANDARD',
                    reconciliationAccountId: data.reconciliationAccountId ?? null,
                    paymentTermsId: data.paymentTermsId ?? null,
                    defaultPaymentMethodCode: data.defaultPaymentMethodCode ?? null,
                    transactionCurrencyCode: data.transactionCurrencyCode ?? null,
                    defaultPurchaseTaxCodeId: data.defaultPurchaseTaxCodeId ?? null,
                    withholdingTaxCodeId: data.withholdingTaxCodeId ?? null,
                    taxIdentificationNumber: data.taxIdentificationNumber ?? null,
                    taxClassification: data.taxClassification ?? null,
                    invoiceToleranceAmount: data.invoiceToleranceAmount ?? null,
                    invoiceTolerancePercent: data.invoiceTolerancePercent ?? null,
                    ...(enriched
                        ? {
                              invoiceToleranceGroup:
                                  data.invoiceToleranceGroup ?? null,
                              vatApplicable: data.vatApplicable ?? false,
                              financialClassification:
                                  data.financialClassification ?? null,
                          }
                        : {}),
                    postingBlocked: data.postingBlocked ?? false,
                    paymentBlocked: data.paymentBlocked ?? false,
                    alternativePayeeSupplierId: data.alternativePayeeSupplierId ?? null,
                    alternativePayeeAuthorized: data.alternativePayeeAuthorized ?? false,
                    alternativePayeeAuthorizedBy:
                        data.alternativePayeeAuthorizedBy ?? null,
                    alternativePayeeAuthorizedAt:
                        data.alternativePayeeAuthorizedAt ?? null,
                    status: data.status ?? 'ACTIVE',
                    createdBy: user?.id ?? null,
                    updatedBy: user?.id ?? null,
                },
                update: data,
                select: this.supplierCompanyAccountSelect(enriched),
            })
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId: dto.companyId,
                    actorId: user?.id ?? null,
                    action: existing ? 'AP_SUPPLIER_ACCOUNT_UPDATE' : 'AP_SUPPLIER_ACCOUNT_CREATE',
                    entityType: 'FicoSupplierCompanyAccount',
                    entityId: row.id,
                    newValues: {
                        supplierId,
                        supplierAccountGroup: row.supplierAccountGroup,
                        reconciliationAccountId: row.reconciliationAccountId,
                        ...(enriched
                            ? {
                                  invoiceToleranceGroup: (row as any).invoiceToleranceGroup,
                                  vatApplicable: (row as any).vatApplicable,
                                  financialClassification: (row as any).financialClassification,
                              }
                            : {}),
                        status: row.status,
                    },
                },
            })
            return row
        })
        return account
    }

    /** Audit history of the supplier's AP financial account and bank approvals. */
    async getSupplierAudit(supplierId: string, companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const account = await this.prisma.ficoSupplierCompanyAccount.findUnique({
            where: { supplierId_companyId: { supplierId, companyId } },
            select: { id: true },
        })
        if (!account) return []
        const approvals = await this.prisma.ficoSupplierBankApproval.findMany({
            where: { supplierCompanyAccountId: account.id },
            select: { id: true },
        })
        return this.prisma.ficoAccountingAuditLog.findMany({
            where: {
                companyId,
                OR: [
                    { entityType: 'FicoSupplierCompanyAccount', entityId: account.id },
                    {
                        entityType: 'FicoSupplierBankApproval',
                        entityId: { in: approvals.map((a) => a.id) },
                    },
                ],
            },
            orderBy: { createdAt: 'desc' },
            take: 200,
        })
    }

    async getSupplierCompanyAccount(
        supplierId: string,
        companyId: string,
        user: Actor,
    ) {
        await this.access.assertAccess(user, companyId)
        const enriched = await this.hasApFinancialFields()
        return this.prisma.ficoSupplierCompanyAccount.findUnique({
            where: { supplierId_companyId: { supplierId, companyId } },
            select: this.supplierCompanyAccountSelect(enriched),
        })
    }

    async upsertSupplierBankApproval(
        supplierId: string,
        bankAccountId: string,
        dto: UpsertSupplierBankApprovalDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const companyAccount = await this.prisma.ficoSupplierCompanyAccount.findUnique({
            where: {
                supplierId_companyId: { supplierId, companyId: dto.companyId },
            },
            select: { id: true },
        })
        if (!companyAccount) {
            throw new BadRequestException(
                'Create supplier company accounting data before approving a bank account.',
            )
        }
        const bank = await this.prisma.mmSupplierBankAccount.findFirst({
            where: { id: bankAccountId, supplierId, isActive: true },
            select: { id: true },
        })
        if (!bank) {
            throw new BadRequestException(
                'Active supplier bank account not found for this supplier.',
            )
        }
        const enriched = await this.hasApFinancialFields()

        const verificationStatus = dto.verificationStatus ?? 'UNVERIFIED'
        const verifiedAt =
            verificationStatus === 'VERIFIED'
                ? dto.verifiedAt
                    ? new Date(dto.verifiedAt)
                    : new Date()
                : null
        const verifiedBy =
            verificationStatus === 'VERIFIED'
                ? cleanOptional(dto.verifiedBy) ?? user?.id ?? null
                : null
        const effectiveFrom = dto.effectiveFrom ? new Date(dto.effectiveFrom) : null

        return this.prisma.$transaction(async (tx) => {
            if (dto.isDefault) {
                await tx.ficoSupplierBankApproval.updateMany({
                    where: { supplierCompanyAccountId: companyAccount.id },
                    data: { isDefault: false },
                })
            }
            const approval = await tx.ficoSupplierBankApproval.upsert({
                where: {
                    supplierCompanyAccountId_supplierBankAccountId: {
                        supplierCompanyAccountId: companyAccount.id,
                        supplierBankAccountId: bankAccountId,
                    },
                },
                create: {
                    supplierCompanyAccountId: companyAccount.id,
                    supplierBankAccountId: bankAccountId,
                    companyId: dto.companyId,
                    status: dto.status ?? 'ACTIVE',
                    isDefault: dto.isDefault ?? false,
                    approvedBy: user?.id ?? null,
                    approvedAt: new Date(),
                    remarks: cleanOptional(dto.remarks) ?? null,
                    ...(enriched ? { verificationStatus, verifiedBy, verifiedAt, effectiveFrom } : {}),
                },
                update: {
                    status: dto.status,
                    isDefault: dto.isDefault,
                    approvedBy: user?.id ?? null,
                    approvedAt: new Date(),
                    remarks: cleanOptional(dto.remarks),
                    ...(enriched ? { verificationStatus, verifiedBy, verifiedAt, effectiveFrom } : {}),
                },
                select: {
                    id: true,
                    supplierCompanyAccountId: true,
                    supplierBankAccountId: true,
                    companyId: true,
                    status: true,
                    isDefault: true,
                    approvedBy: true,
                    approvedAt: true,
                    remarks: true,
                    createdAt: true,
                    updatedAt: true,
                    ...(enriched
                        ? { verificationStatus: true, verifiedBy: true, verifiedAt: true, effectiveFrom: true }
                        : {}),
                    supplierBankAccount: true,
                },
            })
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId: dto.companyId,
                    actorId: user?.id ?? null,
                    action: 'AP_SUPPLIER_BANK_APPROVAL_UPSERT',
                    entityType: 'FicoSupplierBankApproval',
                    entityId: approval.id,
                    newValues: {
                        supplierId,
                        supplierBankAccountId: bankAccountId,
                        status: approval.status,
                        isDefault: approval.isDefault,
                        ...(enriched
                            ? {
                                  verificationStatus: (approval as any).verificationStatus,
                                  effectiveFrom: (approval as any).effectiveFrom,
                              }
                            : {}),
                    },
                },
            })
            return approval
        })
    }

    async postPayment(dto: CreateFicoApPaymentDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        const paymentDate = day(dto.paymentDate)
        const postingDate = day(dto.postingDate ?? dto.paymentDate)
        const currencyCode = dto.currencyCode.trim().toUpperCase()
        const allocations = dto.allocations.map((allocation) => ({
            openItemId: allocation.openItemId,
            amount: money(allocation.amount),
            allocationMode: allocation.allocationMode,
        }))
        if (new Set(allocations.map((allocation) => allocation.openItemId)).size !== allocations.length) {
            throw new BadRequestException('A payment may allocate to each open item only once.')
        }
        const allocatedAmount = allocations.reduce(
            (total, allocation) => total.plus(allocation.amount),
            new Decimal(0),
        )
        if (!allocatedAmount.gt(0)) {
            throw new BadRequestException('Payment allocation total must be greater than zero.')
        }
        const onAccountAmount = money(dto.onAccountAmount ?? 0)
        const withholdingAmount = money(dto.withholdingAmount ?? 0)
        const discountAmount = money(dto.discountAmount ?? 0)
        if (discountAmount.gt(MONEY_TOLERANCE)) {
            throw new BadRequestException(
                'Payment-time cash discount G/L is not configured. Clear discountAmount or configure PURCHASE_DISCOUNT before posting.',
            )
        }
        const netDisbursement = allocatedAmount.plus(onAccountAmount).minus(withholdingAmount)
        if (!netDisbursement.gt(0)) {
            throw new BadRequestException('Net disbursement must be greater than zero.')
        }
        const totalAmount = netDisbursement
        const idempotencyKey = this.paymentIdempotencyKey(dto, allocations)
        const existing = await this.prisma.ficoApPayment.findUnique({
            where: { idempotencyKey },
            select: {
                id: true,
                journalEntryId: true,
                paymentNumber: true,
                executionStatus: true,
                postingStatus: true,
            },
        })
        if (existing && existing.postingStatus === 'POSTED') {
            return { ...existing, duplicate: true, created: false }
        }
        const draftPaymentId = dto.draftPaymentId ?? existing?.id ?? null
        if (draftPaymentId && dto.draftOnly) {
            throw new BadRequestException('Cannot recreate a draft payment as draftOnly.')
        }

        const enriched = await this.hasApFinancialFields()
        const companyAccount = await this.prisma.ficoSupplierCompanyAccount.findUnique({
            where: {
                supplierId_companyId: { supplierId: dto.supplierId, companyId: dto.companyId },
            },
            select: this.supplierCompanyAccountSelect(enriched),
        })
        this.assertSupplierTransactionCurrency(companyAccount, currencyCode)
        if (companyAccount?.paymentBlocked) {
            throw new BadRequestException('Supplier accounting master has a payment block.')
        }

        const bankApproval = dto.supplierBankApprovalId
            ? companyAccount?.bankApprovals.find(
                  (approval) =>
                      approval.id === dto.supplierBankApprovalId &&
                      approval.status === 'ACTIVE',
              )
            : companyAccount?.bankApprovals.find(
                  (approval) => approval.status === 'ACTIVE' && approval.isDefault,
              )
        if (dto.supplierBankApprovalId && !bankApproval) {
            throw new BadRequestException(
                'Selected supplier bank account is not approved for this company.',
            )
        }
        if (enriched && bankApproval) {
            const settings = await this.prisma.ficoCompanyAccountingSettings.findUnique({
                where: { companyId: dto.companyId },
                select: { bankVerificationRequired: true },
            })
            if (settings?.bankVerificationRequired) {
                if ((bankApproval as any).verificationStatus !== 'VERIFIED') {
                    throw new BadRequestException(
                        'Selected supplier bank account is not verified for electronic disbursement.',
                    )
                }
                if ((bankApproval as any).effectiveFrom && (bankApproval as any).effectiveFrom > postingDate) {
                    throw new BadRequestException(
                        'Selected supplier bank approval is not effective on the payment date.',
                    )
                }
            }
        }
        const bankApprovalId = bankApproval?.id ?? null

        const openItems = await this.prisma.ficoApOpenItem.findMany({
            where: { id: { in: allocations.map((allocation) => allocation.openItemId) } },
            include: { document: true },
        })
        this.assertPaymentOpenItems({
            openItems,
            allocations,
            companyId: dto.companyId,
            supplierId: dto.supplierId,
            currencyCode,
        })

        const paymentMethodCode =
            dto.paymentMethodCode?.trim().toUpperCase() ??
            companyAccount?.defaultPaymentMethodCode?.trim().toUpperCase() ??
            'BANK_TRANSFER'
        const settlementPattern = apPaymentSettlementPattern(paymentMethodCode)
        const usesBankClearing = apPaymentUsesBankClearing(paymentMethodCode)

        if (dto.draftOnly) {
            return this.createDraftPaymentRecord({
                dto,
                user,
                paymentDate,
                postingDate,
                currencyCode,
                allocations,
                allocatedAmount,
                onAccountAmount,
                withholdingAmount,
                discountAmount,
                totalAmount,
                netDisbursement,
                idempotencyKey,
                companyAccountId: companyAccount?.id ?? null,
                bankApprovalId,
                paymentMethodCode,
                settlementPattern,
                usesBankClearing,
            })
        }

        const disbursement = await this.resolveApDisbursementAccount({
            companyId: dto.companyId,
            postingDate,
            currencyCode,
            paymentMethodCode,
            bankAccountId: dto.bankAccountId ?? null,
            treasuryAccountId: dto.treasuryAccountId ?? null,
            branchId: dto.branchId ?? null,
            supplierAccountGroup: companyAccount?.supplierAccountGroup?.trim() || 'STANDARD',
        })

        const debitByReconciliationAccount = new Map<string, Decimal>()
        for (const allocation of allocations) {
            const item = openItems.find((row) => row.id === allocation.openItemId)!
            if (!item.reconciliationAccountId) {
                throw new BadRequestException(
                    'Supplier payment can only clear items with a reconciliation account snapshot.',
                )
            }
            debitByReconciliationAccount.set(
                item.reconciliationAccountId,
                (debitByReconciliationAccount.get(item.reconciliationAccountId) ?? new Decimal(0)).plus(
                    allocation.amount,
                ),
            )
        }

        let advanceGlAccountId: string | null = null
        if (onAccountAmount.gt(0)) {
            const advance = await this.resolveSingleRuleLine({
                companyId: dto.companyId,
                postingDate,
                currencyCode,
                transactionKeyCode: 'SUPPLIER_ADVANCE',
                transactionType: 'SUPPLIER_ADVANCE',
                side: 'DEBIT',
                supplierAccountGroup:
                    companyAccount?.supplierAccountGroup?.trim() || 'STANDARD',
                paymentMethodCode,
                purpose: 'authorized on-account / supplier advance from overpayment',
            })
            advanceGlAccountId = advance.glAccountId
        }

        let paymentId: string | null = null
        const journalResult = await this.journal.postAutomaticJournal({
            companyId: dto.companyId,
            documentType: 'AP_PAYMENT',
            documentDate: paymentDate,
            postingDate,
            currencyCode,
            sourceModule: 'AP',
            sourceDocumentType: 'AP_PAYMENT',
            sourceDocumentId: idempotencyKey,
            supplierId: dto.supplierId,
            idempotencyKey,
            sourcePostingKey: idempotencyKey,
            description: `Supplier payment${dto.paymentReference ? ` ${dto.paymentReference}` : ''}`,
            reference: dto.paymentReference ?? null,
            lines: [
                ...[...debitByReconciliationAccount.entries()].map(
                    ([glAccountId, amount]) => ({
                        glAccountId,
                        debit: amount,
                        credit: new Decimal(0),
                        description: 'Supplier open-item clearing',
                        branchId: dto.branchId ?? null,
                    }),
                ),
                ...(advanceGlAccountId
                    ? [
                          {
                              glAccountId: advanceGlAccountId,
                              debit: onAccountAmount,
                              credit: new Decimal(0),
                              description: 'Supplier advance / on-account',
                              branchId: dto.branchId ?? null,
                          },
                      ]
                    : []),
                {
                    glAccountId: disbursement.glAccountId,
                    debit: new Decimal(0),
                    credit: totalAmount,
                    description: usesBankClearing
                        ? 'Outgoing bank clearing'
                        : 'Cash / bank disbursement',
                    branchId: dto.branchId ?? null,
                },
            ],
            metadata: {
                apPayment: true,
                paymentMethodCode,
                settlementPattern,
                bankAccountId: dto.bankAccountId ?? null,
                treasuryAccountId: disbursement.treasuryAccountId ?? null,
                allocationCount: allocations.length,
                onAccountAmount: onAccountAmount.toString(),
            },
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            actorUserId: user?.id ?? null,
            subledgerPosting: 'AP',
            afterPersist: async (tx, journal) => {
                const currentItems = await this.lockAndLoadOpenItems(tx, allocations)
                this.assertPaymentOpenItems({
                    openItems: currentItems,
                    allocations,
                    companyId: dto.companyId,
                    supplierId: dto.supplierId,
                    currencyCode,
                })
                let onAccountOpenItemId: string | null = null
                if (onAccountAmount.gt(0) && advanceGlAccountId) {
                    const advanceDoc = await tx.ficoApDocument.create({
                        data: {
                            companyId: dto.companyId,
                            supplierId: dto.supplierId,
                            documentType: 'ADVANCE',
                            status: 'POSTED',
                            documentDate: paymentDate,
                            postingDate,
                            baselineDate: paymentDate,
                            dueDate: null,
                            currencyCode,
                            netAmount: onAccountAmount,
                            taxAmount: new Decimal(0),
                            withholdingAmount: new Decimal(0),
                            grossAmount: onAccountAmount,
                            liabilityAmount: onAccountAmount,
                            reconciliationAccountId: advanceGlAccountId,
                            journalEntryId: journal.id,
                            referenceNumber: `ADV-${journal.documentNumber ?? journal.id}`,
                            createdBy: user?.id ?? null,
                        },
                    })
                    const advanceItem = await tx.ficoApOpenItem.create({
                        data: {
                            companyId: dto.companyId,
                            supplierId: dto.supplierId,
                            branchId: dto.branchId ?? null,
                            documentId: advanceDoc.id,
                            reconciliationAccountId: advanceGlAccountId,
                            itemType: 'ADVANCE',
                            direction: 'DEBIT',
                            originalAmount: onAccountAmount,
                            openAmount: onAccountAmount,
                            currencyCode,
                            baselineDate: paymentDate,
                            dueDate: null,
                            status: 'OPEN',
                        },
                    })
                    onAccountOpenItemId = advanceItem.id
                }
                const sharedPaymentFields = {
                    companyId: dto.companyId,
                    supplierId: dto.supplierId,
                    supplierCompanyAccountId: companyAccount?.id ?? null,
                    branchId: dto.branchId ?? null,
                    journalEntryId: journal.id,
                    supplierBankApprovalId: bankApprovalId,
                    idempotencyKey,
                    paymentDate,
                    postingDate,
                    currencyCode,
                    exchangeRate: money(dto.exchangeRate ?? 1),
                    totalAmount,
                    allocatedAmount,
                    onAccountAmount,
                    withholdingAmount,
                    discountAmount,
                    netDisbursementAmount: netDisbursement,
                    paymentMethodCode,
                    settlementPattern,
                    bankAccountId: dto.bankAccountId ?? null,
                    treasuryAccountId: disbursement.treasuryAccountId ?? null,
                    clearingGlAccountId: usesBankClearing ? disbursement.glAccountId : null,
                    paymentReference: dto.paymentReference?.trim() || null,
                    bankTransactionReference:
                        dto.bankTransactionReference?.trim() || null,
                    checkNumber: dto.checkNumber?.trim() || null,
                    externalPaymentReference:
                        dto.externalPaymentReference?.trim() || null,
                    paymentProposalId: dto.paymentProposalId ?? null,
                    onAccountOpenItemId,
                    status: 'POSTED' as const,
                    executionStatus: 'EXECUTED' as const,
                    postingStatus: 'POSTED' as const,
                    bankReconStatus: usesBankClearing
                        ? ('PENDING_RECONCILIATION' as const)
                        : ('NOT_APPLICABLE' as const),
                    executedAt: new Date(),
                    executedBy: user?.id ?? null,
                    postedAt: new Date(),
                    postedBy: user?.id ?? null,
                }
                const payment = draftPaymentId
                    ? await tx.ficoApPayment.update({
                          where: { id: draftPaymentId },
                          data: {
                              ...sharedPaymentFields,
                              paymentNumber: `PAY-${journal.documentNumber ?? journal.id}`,
                          },
                      })
                    : await tx.ficoApPayment.create({
                          data: {
                              ...sharedPaymentFields,
                              paymentNumber: `PAY-${journal.documentNumber ?? journal.id}`,
                              createdBy: user?.id ?? null,
                          },
                      })
                paymentId = payment.id
                if (draftPaymentId) {
                    await tx.ficoApPaymentAllocation.deleteMany({
                        where: { paymentId: payment.id, status: 'PLANNED' },
                    })
                }
                for (const allocation of allocations) {
                    const openItem = currentItems.find(
                        (item) => item.id === allocation.openItemId,
                    )!
                    const modeResult = resolveApAllocationMode(
                        allocation.allocationMode,
                        allocation.amount,
                        openItem.openAmount,
                    )
                    if (modeResult.error) {
                        throw new BadRequestException(modeResult.error)
                    }
                    const residualOpenItemId =
                        modeResult.mode === 'RESIDUAL_ITEM'
                            ? await this.createResidualOpenItem(tx, {
                                  parent: openItem,
                                  paidAmount: allocation.amount,
                                  paymentDate: postingDate,
                                  journalEntryId: journal.id,
                                  paymentId: payment.id,
                                  userId: user?.id ?? null,
                              })
                            : null
                    await tx.ficoApPaymentAllocation.create({
                        data: {
                            paymentId: payment.id,
                            openItemId: openItem.id,
                            companyId: dto.companyId,
                            supplierId: dto.supplierId,
                            currencyCode,
                            companyCurrencyAmount: allocation.amount,
                            allocationDate: postingDate,
                            allocationMode: modeResult.mode,
                            amount: allocation.amount,
                            status: 'CLEARED',
                            residualOpenItemId,
                            createdBy: user?.id ?? null,
                        },
                    })
                    await this.syncOpenItemBalanceFromAllocations(tx, {
                        openItemId: openItem.id,
                        originalAmount: openItem.originalAmount,
                        clearingDate: postingDate,
                    })
                }
                await tx.ficoAccountingAuditLog.create({
                    data: {
                        companyId: dto.companyId,
                        actorId: user?.id ?? null,
                        action: 'AP_PAYMENT_POST',
                        entityType: 'FicoApPayment',
                        entityId: payment.id,
                        newValues: {
                            journalEntryId: journal.id,
                            paymentNumber: payment.paymentNumber,
                            totalAmount: totalAmount.toString(),
                            settlementPattern,
                            allocationCount: allocations.length,
                            onAccountAmount: onAccountAmount.toString(),
                        },
                    },
                })
            },
        })

        if (journalResult.duplicate) {
            const duplicate = await this.prisma.ficoApPayment.findUnique({
                where: { idempotencyKey },
                select: { id: true, journalEntryId: true, paymentNumber: true },
            })
            if (duplicate) return { ...duplicate, duplicate: true, created: false }
        }
        return {
            id: paymentId,
            journalEntryId: journalResult.journalEntryId,
            documentNumber: journalResult.documentNumber,
            duplicate: journalResult.duplicate,
            created: journalResult.created,
            executionStatus: 'EXECUTED',
            postingStatus: 'POSTED',
            bankReconStatus: usesBankClearing ? 'PENDING_RECONCILIATION' : 'NOT_APPLICABLE',
        }
    }

    /**
     * Phase 13 residual-item clearing: close parent remainder onto a new residual OI.
     * Subledger-only when recon account is unchanged — no extra AP/Bank journal.
     */
    private async createResidualOpenItem(
        tx: Prisma.TransactionClient,
        input: {
            parent: {
                id: string
                companyId: string
                supplierId: string
                branchId?: string | null
                reconciliationAccountId: string | null
                itemType: string
                direction: string
                originalAmount: Prisma.Decimal | Decimal
                openAmount: Prisma.Decimal | Decimal
                currencyCode: string
                baselineDate: Date
                dueDate: Date | null
                documentId: string
            }
            paidAmount: Decimal
            paymentDate: Date
            journalEntryId: string
            paymentId?: string | null
            clearingId?: string | null
            userId: string | null
        },
    ) {
        const remainder = money(input.parent.openAmount).minus(input.paidAmount)
        if (!remainder.gt(MONEY_TOLERANCE)) {
            throw new BadRequestException(
                'Residual open item requires a positive remaining balance after allocation.',
            )
        }
        const residualDoc = await tx.ficoApDocument.create({
            data: {
                companyId: input.parent.companyId,
                supplierId: input.parent.supplierId,
                journalEntryId: input.journalEntryId,
                documentType: 'RESIDUAL',
                status: 'POSTED',
                referenceNumber: `RES-${input.parent.id.slice(-8)}`,
                documentDate: input.paymentDate,
                postingDate: input.paymentDate,
                baselineDate: input.parent.baselineDate,
                dueDate: input.parent.dueDate,
                currencyCode: input.parent.currencyCode,
                netAmount: remainder,
                taxAmount: new Decimal(0),
                withholdingAmount: new Decimal(0),
                grossAmount: remainder,
                liabilityAmount: remainder,
                reconciliationAccountId: input.parent.reconciliationAccountId,
                createdBy: input.userId,
            },
        })
        const residual = await tx.ficoApOpenItem.create({
            data: {
                companyId: input.parent.companyId,
                supplierId: input.parent.supplierId,
                branchId: input.parent.branchId ?? null,
                documentId: residualDoc.id,
                reconciliationAccountId: input.parent.reconciliationAccountId,
                itemType: 'RESIDUAL',
                direction: input.parent.direction,
                originalAmount: remainder,
                openAmount: remainder,
                currencyCode: input.parent.currencyCode,
                baselineDate: input.parent.baselineDate,
                dueDate: input.parent.dueDate,
                parentOpenItemId: input.parent.id,
                status: 'OPEN',
            },
        })
        await tx.ficoApResidualTransfer.create({
            data: {
                companyId: input.parent.companyId,
                supplierId: input.parent.supplierId,
                fromOpenItemId: input.parent.id,
                toOpenItemId: residual.id,
                amount: remainder,
                currencyCode: input.parent.currencyCode,
                transferDate: input.paymentDate,
                status: 'CLEARED',
                sourcePaymentId: input.paymentId ?? null,
                sourceClearingId: input.clearingId ?? null,
                createdBy: input.userId,
            },
        })
        return residual.id
    }

    /**
     * Phase 13 — reverse residual transfers created by a payment or clearing.
     * Restores parent open-item capacity via sync; does not rewrite historical journals.
     */
    private async reverseResidualTransfersForSource(
        tx: Prisma.TransactionClient,
        input: {
            paymentId?: string | null
            clearingId?: string | null
            userId: string | null
        },
    ): Promise<string[]> {
        if (!input.paymentId && !input.clearingId) return []
        const transfers = await tx.ficoApResidualTransfer.findMany({
            where: {
                status: 'CLEARED',
                ...(input.paymentId ? { sourcePaymentId: input.paymentId } : {}),
                ...(input.clearingId ? { sourceClearingId: input.clearingId } : {}),
            },
        })
        const parentIds: string[] = []
        for (const transfer of transfers) {
            const residual = await tx.ficoApOpenItem.findUnique({
                where: { id: transfer.toOpenItemId },
            })
            if (!residual) {
                throw new ConflictException(
                    'Residual open item disappeared during clearing reversal.',
                )
            }
            const residualStillVirgin =
                residual.status === 'OPEN' &&
                money(residual.openAmount)
                    .minus(money(residual.originalAmount))
                    .abs()
                    .lte(MONEY_TOLERANCE)
            if (!residualStillVirgin) {
                throw new BadRequestException(
                    'Cannot reverse allocation: the residual open item has subsequent settlements.',
                )
            }
            await tx.ficoApResidualTransfer.update({
                where: { id: transfer.id },
                data: {
                    status: 'REVERSED',
                    reversedAt: new Date(),
                    reversedBy: input.userId,
                },
            })
            await tx.ficoApOpenItem.update({
                where: { id: residual.id },
                data: {
                    status: 'REVERSED',
                    openAmount: new Decimal(0),
                    clearedAt: new Date(),
                },
            })
            await tx.ficoApDocument.update({
                where: { id: residual.documentId },
                data: { status: 'REVERSED' },
            })
            parentIds.push(transfer.fromOpenItemId)
        }
        return parentIds
    }

    private async reverseOnAccountOpenItem(
        tx: Prisma.TransactionClient,
        input: {
            onAccountOpenItemId: string | null | undefined
            userId: string | null
        },
    ) {
        if (!input.onAccountOpenItemId) return
        const advance = await tx.ficoApOpenItem.findUnique({
            where: { id: input.onAccountOpenItemId },
        })
        if (!advance) return
        const virgin =
            ['OPEN', 'PARTIALLY_CLEARED'].includes(advance.status) &&
            money(advance.openAmount)
                .minus(money(advance.originalAmount))
                .abs()
                .lte(MONEY_TOLERANCE)
        if (!virgin) {
            throw new BadRequestException(
                'Cannot reverse payment: the on-account advance open item has subsequent clearings.',
            )
        }
        await tx.ficoApOpenItem.update({
            where: { id: advance.id },
            data: {
                status: 'REVERSED',
                openAmount: new Decimal(0),
                clearedAt: new Date(),
            },
        })
        await tx.ficoApDocument.update({
            where: { id: advance.documentId },
            data: { status: 'REVERSED' },
        })
    }

    private async createDraftPaymentRecord(input: {
        dto: CreateFicoApPaymentDto
        user: Actor
        paymentDate: Date
        postingDate: Date
        currencyCode: string
        allocations: Array<{ openItemId: string; amount: Decimal }>
        allocatedAmount: Decimal
        onAccountAmount: Decimal
        withholdingAmount: Decimal
        discountAmount: Decimal
        totalAmount: Decimal
        netDisbursement: Decimal
        idempotencyKey: string
        companyAccountId: string | null
        bankApprovalId: string | null
        paymentMethodCode: string
        settlementPattern: string
        usesBankClearing: boolean
    }) {
        const seq = await this.prisma.ficoApPayment.count({
            where: { companyId: input.dto.companyId },
        })
        const paymentNumber = `PAY-DRAFT-${new Date().getUTCFullYear()}-${String(seq + 1).padStart(6, '0')}`
        const payment = await this.prisma.$transaction(async (tx) => {
            const created = await tx.ficoApPayment.create({
                data: {
                    companyId: input.dto.companyId,
                    supplierId: input.dto.supplierId,
                    supplierCompanyAccountId: input.companyAccountId,
                    branchId: input.dto.branchId ?? null,
                    supplierBankApprovalId: input.bankApprovalId,
                    paymentNumber,
                    idempotencyKey: input.idempotencyKey,
                    paymentDate: input.paymentDate,
                    postingDate: input.postingDate,
                    currencyCode: input.currencyCode,
                    exchangeRate: money(input.dto.exchangeRate ?? 1),
                    totalAmount: input.totalAmount,
                    allocatedAmount: input.allocatedAmount,
                    onAccountAmount: input.onAccountAmount,
                    withholdingAmount: input.withholdingAmount,
                    discountAmount: input.discountAmount,
                    netDisbursementAmount: input.netDisbursement,
                    paymentMethodCode: input.paymentMethodCode,
                    settlementPattern: input.settlementPattern,
                    bankAccountId: input.dto.bankAccountId ?? null,
                    treasuryAccountId: input.dto.treasuryAccountId ?? null,
                    paymentReference: input.dto.paymentReference?.trim() || null,
                    bankTransactionReference:
                        input.dto.bankTransactionReference?.trim() || null,
                    checkNumber: input.dto.checkNumber?.trim() || null,
                    externalPaymentReference:
                        input.dto.externalPaymentReference?.trim() || null,
                    paymentProposalId: input.dto.paymentProposalId ?? null,
                    status: 'DRAFT',
                    executionStatus: 'DRAFT',
                    postingStatus: 'NOT_POSTED',
                    bankReconStatus: input.usesBankClearing
                        ? 'PENDING_RECONCILIATION'
                        : 'NOT_APPLICABLE',
                    createdBy: input.user?.id ?? null,
                },
            })
            for (const allocation of input.allocations) {
                await tx.ficoApPaymentAllocation.create({
                    data: {
                        paymentId: created.id,
                        openItemId: allocation.openItemId,
                        amount: allocation.amount,
                        status: 'PLANNED',
                    },
                })
            }
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId: input.dto.companyId,
                    actorId: input.user?.id ?? null,
                    action: 'AP_PAYMENT_DRAFT_CREATE',
                    entityType: 'FicoApPayment',
                    entityId: created.id,
                    newValues: {
                        paymentNumber,
                        executionStatus: 'DRAFT',
                        postingStatus: 'NOT_POSTED',
                    },
                },
            })
            return created
        })
        return {
            id: payment.id,
            paymentNumber: payment.paymentNumber,
            journalEntryId: null,
            duplicate: false,
            created: true,
            executionStatus: 'DRAFT',
            postingStatus: 'NOT_POSTED',
            bankReconStatus: payment.bankReconStatus,
        }
    }

    private async resolveApDisbursementAccount(input: {
        companyId: string
        postingDate: Date
        currencyCode: string
        paymentMethodCode: string
        bankAccountId: string | null
        treasuryAccountId: string | null
        branchId: string | null
        supplierAccountGroup: string
    }) {
        const key = apPaymentDisbursementTransactionKey(input.paymentMethodCode)
        try {
            const treasury = await this.treasuryPaymentResolution.resolvePaymentAccount({
                companyId: input.companyId,
                paymentMethodCode: input.paymentMethodCode,
                currencyCode: input.currencyCode,
                postingDate: input.postingDate,
                branchId: input.branchId,
                treasuryAccountId: input.treasuryAccountId,
                side: 'CREDIT',
                transactionPurpose: 'supplier disbursement',
            })
            // For clearing methods prefer BANK_CLEARING determination over main bank treasury.
            if (key === 'BANK_CLEARING') {
                try {
                    const clearing = await this.resolveSingleRuleLine({
                        companyId: input.companyId,
                        postingDate: input.postingDate,
                        currencyCode: input.currencyCode,
                        transactionKeyCode: 'BANK_CLEARING',
                        transactionType: 'SUPPLIER_PAYMENT',
                        side: 'CREDIT',
                        supplierAccountGroup: input.supplierAccountGroup,
                        paymentMethodCode: input.paymentMethodCode,
                        bankAccountId: input.bankAccountId,
                        purpose: 'supplier payment outgoing bank clearing',
                    })
                    return {
                        glAccountId: clearing.glAccountId,
                        treasuryAccountId: treasury.treasuryAccountId ?? null,
                        source: 'BANK_CLEARING',
                    }
                } catch {
                    return {
                        glAccountId: treasury.glAccountId,
                        treasuryAccountId: treasury.treasuryAccountId ?? null,
                        source: treasury.source,
                    }
                }
            }
            return {
                glAccountId: treasury.glAccountId,
                treasuryAccountId: treasury.treasuryAccountId ?? null,
                source: treasury.source,
            }
        } catch {
            const fallbackKey = key === 'BANK_CLEARING' ? 'BANK_ACCOUNT' : key
            const line = await this.resolveSingleRuleLine({
                companyId: input.companyId,
                postingDate: input.postingDate,
                currencyCode: input.currencyCode,
                transactionKeyCode: fallbackKey,
                transactionType: 'SUPPLIER_PAYMENT',
                side: 'CREDIT',
                supplierAccountGroup: input.supplierAccountGroup,
                paymentMethodCode: input.paymentMethodCode,
                bankAccountId: input.bankAccountId,
                purpose: 'supplier payment disbursement account',
            })
            return {
                glAccountId: line.glAccountId,
                treasuryAccountId: null,
                source: 'ACCOUNT_DETERMINATION',
            }
        }
    }

    /**
     * Posts a supplier credit memo, debit adjustment, or advance through the
     * central engine and immediately creates its FICO-owned open item.
     */
    /**
     * Posts a non-PO or expense supplier invoice in FICO with automatic journal
     * and supplier open-item creation (no MM source document).
     */
    async postDirectSupplierInvoice(dto: CreateFicoApDirectInvoiceDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        const supplierInvoiceNumber = dto.supplierInvoiceNumber.trim()
        if (!supplierInvoiceNumber) {
            throw new BadRequestException('Supplier invoice number is required.')
        }
        await this.assertUniqueSupplierInvoiceReference(
            dto.companyId,
            dto.supplierId,
            supplierInvoiceNumber,
        )

        const postingDate = day(dto.postingDate)
        const documentDate = day(dto.documentDate)
        const baselineDate = day(dto.baselineDate ?? dto.documentDate)
        const currencyCode = dto.currencyCode.trim().toUpperCase()
        const idempotencyKey = dto.idempotencyKey?.trim()
            ? `AP_${dto.invoiceKind}:${dto.companyId}:${dto.idempotencyKey.trim()}`
            : `AP_${dto.invoiceKind}:${dto.companyId}:${dto.supplierId}:${supplierInvoiceNumber.toUpperCase()}`

        const supplier = await this.prisma.mmSupplier.findFirst({
            where: { id: dto.supplierId, deletedAt: null },
            include: { paymentTerms: true },
        })
        if (!supplier) throw new NotFoundException('Supplier not found.')

        const companyAccount = await this.prisma.ficoSupplierCompanyAccount.findUnique({
            where: {
                supplierId_companyId: {
                    supplierId: dto.supplierId,
                    companyId: dto.companyId,
                },
            },
            include: { paymentTerms: true },
        })
        if (companyAccount?.status !== undefined && companyAccount.status !== 'ACTIVE') {
            throw new BadRequestException(
                'Supplier accounting master is inactive for this company.',
            )
        }
        if (companyAccount?.postingBlocked) {
            throw new BadRequestException(
                'Supplier accounting master has a posting block for this company.',
            )
        }
        this.assertSupplierTransactionCurrency(companyAccount, currencyCode)

        const supplierAccountGroup =
            companyAccount?.supplierAccountGroup?.trim() || 'STANDARD'
        const reconciliation = await this.resolveReconciliationAccount({
            companyId: dto.companyId,
            currencyCode,
            postingDate,
            supplierAccountGroup,
            configuredAccountId: companyAccount?.reconciliationAccountId ?? null,
        })

        const grossAmount = money(dto.grossAmount)
        const taxCodeId = dto.taxCodeId ?? companyAccount?.defaultPurchaseTaxCodeId ?? null
        const tax = await this.resolvePurchaseTax({
            taxCodeId,
            companyId: dto.companyId,
            postingDate,
            currencyCode,
            grossAmount,
            sourceTaxAmount: money(dto.taxAmount ?? 0),
        })
        const withholdingTaxCodeId =
            dto.withholdingTaxCodeId ?? companyAccount?.withholdingTaxCodeId ?? null
        const withholding = await this.resolveWithholdingTax({
            taxCodeId: withholdingTaxCodeId,
            companyId: dto.companyId,
            postingDate,
            currencyCode,
            taxableAmount: grossAmount,
        })
        const netAmount = tax.netAmount
        const taxAmount = tax.taxAmount
        const withholdingAmount = withholding.taxAmount
        const liabilityAmount = grossAmount.minus(withholdingAmount)
        if (!liabilityAmount.gt(0)) {
            throw new BadRequestException(
                'Withholding tax cannot fully consume a supplier invoice liability.',
            )
        }

        const plan = await this.composeDirectInvoiceAccounting({
            dto,
            supplier,
            companyAccount,
            supplierAccountGroup,
            reconciliation,
            tax,
            withholding,
            netAmount,
            taxAmount,
            withholdingAmount,
            liabilityAmount,
            postingDate,
            baselineDate,
            currencyCode,
        })

        const appliedTerms = plan.appliedTerms
        const resolvedDueDate = plan.resolvedDueDate
        const dueDate = resolvedDueDate.dueDate
        const snapshotReady = await this.hasDueDateSnapshot()
        const paymentBlocked = dto.paymentBlocked === true
        const lines = plan.lines

        let documentId: string | null = null
        const journalDocumentType =
            dto.invoiceKind === 'EXPENSE_INVOICE'
                ? 'AP_EXPENSE_INVOICE'
                : 'AP_NON_PO_INVOICE'

        const result = await this.journal.postAutomaticJournal({
            companyId: dto.companyId,
            documentType: journalDocumentType,
            documentDate,
            postingDate,
            currencyCode,
            sourceModule: 'AP',
            sourceDocumentType: dto.invoiceKind,
            sourceDocumentId: idempotencyKey,
            supplierId: dto.supplierId,
            idempotencyKey,
            sourcePostingKey: idempotencyKey,
            description: `Supplier invoice ${supplierInvoiceNumber}`,
            reference: supplierInvoiceNumber,
            lines,
            metadata: {
                apDocumentType: dto.invoiceKind,
                supplierInvoiceNumber,
                reconciliationAccountId: reconciliation.glAccountId,
                reconciliationAccountCode: reconciliation.accountCode,
                taxCodeId: tax.taxCodeId,
                withholdingTaxCodeId: withholding.taxCodeId,
                reason: cleanOptional(dto.reason) ?? null,
            },
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            actorUserId: user?.id ?? null,
            subledgerPosting: 'AP',
            afterPersist: async (tx, journal) => {
                const document = await tx.ficoApDocument.create({
                    data: {
                        companyId: dto.companyId,
                        supplierId: dto.supplierId,
                        supplierCompanyAccountId: companyAccount?.id ?? null,
                        journalEntryId: journal.id,
                        documentType: dto.invoiceKind,
                        status: 'POSTED',
                        referenceNumber: supplierInvoiceNumber,
                        documentDate,
                        postingDate,
                        baselineDate,
                        dueDate,
                        ...(snapshotReady
                            ? {
                                  paymentTermsId: appliedTerms?.id ?? null,
                                  paymentTermsCode: appliedTerms?.code ?? null,
                                  paymentTermsSnapshot: this.termsSnapshot(appliedTerms),
                                  baselineMethod: resolvedDueDate.baselineMethod,
                              }
                            : {}),
                        currencyCode,
                        netAmount,
                        taxAmount,
                        withholdingAmount,
                        grossAmount,
                        liabilityAmount,
                        reconciliationAccountId: reconciliation.glAccountId,
                        reconciliationAccountCode: reconciliation.accountCode,
                        taxCodeId: tax.taxCodeId,
                        withholdingTaxCodeId: withholding.taxCodeId,
                        paymentBlocked,
                        createdBy: user?.id ?? null,
                    },
                })
                documentId = document.id
                await tx.ficoApOpenItem.create({
                    data: {
                        companyId: dto.companyId,
                        branchId: null,
                        supplierId: dto.supplierId,
                        documentId: document.id,
                        reconciliationAccountId: reconciliation.glAccountId,
                        itemType: dto.invoiceKind,
                        direction: 'CREDIT',
                        originalAmount: liabilityAmount,
                        openAmount: liabilityAmount,
                        currencyCode,
                        baselineDate,
                        dueDate,
                        paymentBlocked,
                        status: 'OPEN',
                    },
                })
                await tx.ficoAccountingAuditLog.create({
                    data: {
                        companyId: dto.companyId,
                        actorId: user?.id ?? null,
                        action: `AP_${dto.invoiceKind}_POST`,
                        entityType: 'FicoApDocument',
                        entityId: document.id,
                        newValues: {
                            journalEntryId: journal.id,
                            supplierInvoiceNumber,
                            liabilityAmount: liabilityAmount.toString(),
                        },
                    },
                })
            },
        })

        if (result.duplicate) {
            const duplicate = await this.prisma.ficoApDocument.findFirst({
                where: {
                    companyId: dto.companyId,
                    supplierId: dto.supplierId,
                    referenceNumber: supplierInvoiceNumber,
                    documentType: dto.invoiceKind,
                    status: 'POSTED',
                },
            })
            if (duplicate) {
                return { ...duplicate, duplicate: true, created: false }
            }
        }
        return {
            id: documentId,
            journalEntryId: result.journalEntryId,
            documentNumber: result.documentNumber,
            duplicate: result.duplicate,
            created: !result.duplicate,
        }
    }

    async postAdjustment(dto: CreateFicoApAdjustmentDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        return this.postStandaloneApDocument({
            companyId: dto.companyId,
            supplierId: dto.supplierId,
            documentType: dto.documentType,
            documentDate: day(dto.documentDate),
            postingDate: day(dto.postingDate),
            baselineDate: day(dto.baselineDate ?? dto.documentDate),
            dueDate: dto.dueDate ? day(dto.dueDate) : null,
            currencyCode: dto.currencyCode.trim().toUpperCase(),
            amount: money(dto.amount),
            taxAmount: money(dto.taxAmount ?? 0),
            taxCodeId: cleanOptional(dto.taxCodeId),
            referenceNumber: cleanOptional(dto.referenceNumber) ?? null,
            reasonCode: cleanOptional(dto.reasonCode),
            memoOrigin: dto.memoOrigin ?? null,
            reason: cleanOptional(dto.reason) ?? null,
            referencedDocumentId: cleanOptional(dto.referencedDocumentId),
            supplierReturnId: cleanOptional(dto.supplierReturnId),
            overrideEligible: dto.overrideEligible === true,
            overrideEligibleApprovedBy: cleanOptional(dto.overrideEligibleApprovedBy),
            overrideEligibleReason: cleanOptional(dto.overrideEligibleReason),
            paymentBlocked: dto.paymentBlocked === true,
            idempotencyKey: this.adjustmentIdempotencyKey(dto),
            paymentMethodCode: cleanOptional(dto.paymentMethodCode),
            bankAccountId: cleanOptional(dto.bankAccountId),
            user,
        })
    }

    listAdjustmentReasons(documentType?: string) {
        return listApAdjustmentReasons(documentType)
    }

    async previewApAdjustment(dto: CreateFicoApAdjustmentDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        const plan = await this.composeApAdjustmentPlan({
            companyId: dto.companyId,
            supplierId: dto.supplierId,
            documentType: dto.documentType,
            documentDate: day(dto.documentDate),
            postingDate: day(dto.postingDate),
            baselineDate: day(dto.baselineDate ?? dto.documentDate),
            dueDate: dto.dueDate ? day(dto.dueDate) : null,
            currencyCode: dto.currencyCode.trim().toUpperCase(),
            amount: money(dto.amount),
            taxAmount: money(dto.taxAmount ?? 0),
            taxCodeId: cleanOptional(dto.taxCodeId),
            referenceNumber: cleanOptional(dto.referenceNumber) ?? null,
            reasonCode: cleanOptional(dto.reasonCode),
            memoOrigin: dto.memoOrigin ?? null,
            reason: cleanOptional(dto.reason) ?? null,
            referencedDocumentId: cleanOptional(dto.referencedDocumentId),
            supplierReturnId: cleanOptional(dto.supplierReturnId),
            overrideEligible: dto.overrideEligible === true,
            overrideEligibleApprovedBy: cleanOptional(dto.overrideEligibleApprovedBy),
            overrideEligibleReason: cleanOptional(dto.overrideEligibleReason),
            paymentBlocked: dto.paymentBlocked === true,
            idempotencyKey: this.adjustmentIdempotencyKey(dto),
            paymentMethodCode: cleanOptional(dto.paymentMethodCode),
            bankAccountId: cleanOptional(dto.bankAccountId),
            user,
            previewOnly: true,
        })
        return {
            preview: true,
            posted: false,
            companyId: dto.companyId,
            supplierId: dto.supplierId,
            documentType: dto.documentType,
            reasonCode: plan.reasonDef?.code ?? null,
            memoOrigin: plan.memoOrigin,
            offsetRoute: plan.offsetRoute,
            currencyCode: plan.currencyCode,
            documentDate: day(dto.documentDate).toISOString().slice(0, 10),
            postingDate: plan.postingDate.toISOString().slice(0, 10),
            amounts: {
                netAmount: plan.netAmount.toFixed(4),
                taxAmount: plan.taxAmount.toFixed(4),
                grossAmount: plan.grossAmount.toFixed(4),
                liabilityAmount: plan.liabilityAmount.toFixed(4),
            },
            eligible: plan.eligible,
            referencedDocumentId: plan.referencedDocumentId,
            supplierReturnId: plan.supplierReturnId,
            lines: plan.previewLines,
            validationResult: 'OK' as const,
            note: 'Preview only. Final posting re-resolves accounts on the server. Inventory is never credited by a return credit memo.',
        }
    }

    /** Creates a controlled run; it must be separately approved before AP balances can migrate. */
    async createHistoricalMigrationRun(
        dto: CreateFicoApHistoricalMigrationRunDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const fromDate = dto.fromDate ? day(dto.fromDate) : null
        const toDate = dto.toDate ? day(dto.toDate) : null
        if (fromDate && toDate && fromDate > toDate) {
            throw new BadRequestException('Historical migration from date must be on or before the to date.')
        }
        const run = await this.prisma.ficoHistoricalBackpostingRun.create({
            data: {
                companyId: dto.companyId,
                status: 'PREVIEW',
                dryRun: true,
                fromDate,
                toDate,
                requestedBy: user?.id ?? null,
                summary: { apDocumentCount: 0 },
            },
        })
        await this.prisma.ficoAccountingAuditLog.create({
            data: {
                companyId: dto.companyId,
                actorId: user?.id ?? null,
                action: 'AP_HISTORICAL_MIGRATION_CREATE',
                entityType: 'FicoHistoricalBackpostingRun',
                entityId: run.id,
                newValues: { fromDate, toDate, dryRun: true },
            },
        })
        return run
    }

    /** Enforces two-person approval when an identifiable requester is available. */
    async approveHistoricalMigrationRun(
        runId: string,
        companyId: string,
        user: Actor,
    ) {
        await this.access.assertAccess(user, companyId)
        const run = await this.prisma.ficoHistoricalBackpostingRun.findFirst({
            where: { id: runId, companyId },
        })
        if (!run) throw new NotFoundException('Historical AP migration run not found.')
        if (run.status !== 'PREVIEW') {
            throw new BadRequestException('Only a preview AP migration run can be approved.')
        }
        if (run.requestedBy && user?.id && run.requestedBy === user.id) {
            throw new BadRequestException(
                'The requester cannot approve the same historical AP migration run.',
            )
        }
        const approved = await this.prisma.ficoHistoricalBackpostingRun.update({
            where: { id: run.id },
            data: {
                status: 'APPROVED',
                dryRun: false,
                approvedBy: user?.id ?? null,
                approvedAt: new Date(),
            },
        })
        await this.prisma.ficoAccountingAuditLog.create({
            data: {
                companyId,
                actorId: user?.id ?? null,
                action: 'AP_HISTORICAL_MIGRATION_APPROVE',
                entityType: 'FicoHistoricalBackpostingRun',
                entityId: run.id,
                previousValues: { status: run.status, dryRun: run.dryRun },
                newValues: { status: approved.status, dryRun: approved.dryRun },
            },
        })
        return approved
    }

    /**
     * Imports one approved supplier payable opening balance. The AP control
     * account and migration offset both come from approved determination rules.
     */
    async migrateHistoricalBalance(
        runId: string,
        dto: CreateFicoApHistoricalBalanceDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const run = await this.prisma.ficoHistoricalBackpostingRun.findFirst({
            where: { id: runId, companyId: dto.companyId },
        })
        if (!run) throw new NotFoundException('Historical AP migration run not found.')
        if (!['APPROVED', 'EXECUTING', 'EXECUTED'].includes(run.status) || run.dryRun) {
            throw new BadRequestException(
                'Historical AP balances require an approved non-dry-run migration run.',
            )
        }
        const result = await this.postStandaloneApDocument({
            companyId: dto.companyId,
            supplierId: dto.supplierId,
            documentType: 'OPENING_BALANCE',
            documentDate: day(dto.documentDate),
            postingDate: day(dto.postingDate),
            baselineDate: day(dto.documentDate),
            dueDate: dto.dueDate ? day(dto.dueDate) : null,
            currencyCode: dto.currencyCode.trim().toUpperCase(),
            amount: money(dto.amount),
            referenceNumber: dto.referenceNumber.trim(),
            reason: 'Approved historical AP balance migration',
            paymentBlocked: dto.paymentBlocked === true,
            idempotencyKey:
                dto.idempotencyKey?.trim()
                    ? `AP_OPENING_BALANCE:${run.id}:${dto.idempotencyKey.trim()}`
                    : `AP_OPENING_BALANCE:${run.id}:${dto.supplierId}:${dto.referenceNumber.trim()}`,
            historicalBackpostingRunId: run.id,
            allowBlockedSupplier: true,
            user,
        })
        if (result.created) {
            const count = await this.prisma.ficoApDocument.count({
                where: { historicalBackpostingRunId: run.id },
            })
            await this.prisma.ficoHistoricalBackpostingRun.update({
                where: { id: run.id },
                data: {
                    status: 'EXECUTING',
                    executedBy: user?.id ?? null,
                    executedAt: new Date(),
                    summary: { apDocumentCount: count },
                },
            })
        }
        return result
    }

    /** Clears debit supplier items (credits/advances) against supplier liabilities. */
    async postClearing(dto: CreateFicoApClearingDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        const clearingDate = day(dto.clearingDate)
        const currencyCode = dto.currencyCode.trim().toUpperCase()
        const allocations = dto.allocations.map((allocation) => ({
            debitOpenItemId: allocation.debitOpenItemId,
            creditOpenItemId: allocation.creditOpenItemId,
            amount: money(allocation.amount),
            allocationMode: allocation.allocationMode,
        }))
        const duplicatePair = new Set<string>()
        for (const allocation of allocations) {
            if (allocation.debitOpenItemId === allocation.creditOpenItemId) {
                throw new BadRequestException('A clearing allocation requires two different open items.')
            }
            const signature = `${allocation.debitOpenItemId}:${allocation.creditOpenItemId}`
            if (duplicatePair.has(signature)) {
                throw new BadRequestException('A clearing may allocate each debit/credit item pair only once.')
            }
            duplicatePair.add(signature)
        }
        const totalAmount = allocations.reduce(
            (total, allocation) => total.plus(allocation.amount),
            new Decimal(0),
        )
        if (!totalAmount.gt(0)) {
            throw new BadRequestException('AP clearing total must be greater than zero.')
        }
        const idempotencyKey = this.clearingIdempotencyKey(dto, allocations)
        const existing = await this.prisma.ficoApClearing.findUnique({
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
        const openItems = await this.prisma.ficoApOpenItem.findMany({
            where: { id: { in: openItemIds } },
            include: { document: true },
        })
        this.assertClearingOpenItems({
            openItems,
            allocations,
            companyId: dto.companyId,
            supplierId: dto.supplierId,
            currencyCode,
        })

        const debitByAccount = new Map<string, Decimal>()
        const creditByAccount = new Map<string, Decimal>()
        for (const allocation of allocations) {
            const debitItem = openItems.find(
                (item) => item.id === allocation.debitOpenItemId,
            )!
            const creditItem = openItems.find(
                (item) => item.id === allocation.creditOpenItemId,
            )!
            // Reverse each source balance: debit the liability; credit the supplier credit/advance.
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

        let clearingId: string | null = null
        const journalResult = await this.journal.postAutomaticJournal({
            companyId: dto.companyId,
            documentType: 'AP_CLEARING',
            documentDate: clearingDate,
            postingDate: clearingDate,
            currencyCode,
            sourceModule: 'AP',
            sourceDocumentType: 'AP_CLEARING',
            sourceDocumentId: idempotencyKey,
            supplierId: dto.supplierId,
            idempotencyKey,
            sourcePostingKey: idempotencyKey,
            description: `Supplier AP clearing${dto.reference?.trim() ? ` ${dto.reference.trim()}` : ''}`,
            reference: cleanOptional(dto.reference),
            lines: [
                ...[...debitByAccount.entries()].map(([glAccountId, amount]) => ({
                    glAccountId,
                    debit: amount,
                    credit: new Decimal(0),
                    description: 'Supplier liability clearing',
                })),
                ...[...creditByAccount.entries()].map(([glAccountId, amount]) => ({
                    glAccountId,
                    debit: new Decimal(0),
                    credit: amount,
                    description: 'Supplier credit / advance clearing',
                })),
            ],
            metadata: {
                apClearing: true,
                allocationCount: allocations.length,
                sourceAccountSnapshots: true,
            },
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            actorUserId: user?.id ?? null,
            subledgerPosting: 'AP',
            afterPersist: async (tx, journal) => {
                const currentItems = await this.lockAndLoadOpenItemIds(tx, openItemIds)
                this.assertClearingOpenItems({
                    openItems: currentItems,
                    allocations,
                    companyId: dto.companyId,
                    supplierId: dto.supplierId,
                    currencyCode,
                })
                const clearing = await tx.ficoApClearing.create({
                    data: {
                        companyId: dto.companyId,
                        supplierId: dto.supplierId,
                        journalEntryId: journal.id,
                        clearingNumber: `CLR-${journal.documentNumber ?? journal.id}`,
                        idempotencyKey,
                        clearingDate,
                        currencyCode,
                        totalAmount,
                        reference: cleanOptional(dto.reference),
                        status: 'POSTED',
                        createdBy: user?.id ?? null,
                    },
                })
                clearingId = clearing.id
                for (const allocation of allocations) {
                    const creditItem = currentItems.find(
                        (item) => item.id === allocation.creditOpenItemId,
                    )!
                    const modeResult = resolveApAllocationMode(
                        allocation.allocationMode,
                        allocation.amount,
                        creditItem.openAmount,
                    )
                    if (modeResult.error) {
                        throw new BadRequestException(modeResult.error)
                    }
                    const residualOpenItemId =
                        modeResult.mode === 'RESIDUAL_ITEM'
                            ? await this.createResidualOpenItem(tx, {
                                  parent: creditItem,
                                  paidAmount: allocation.amount,
                                  paymentDate: clearingDate,
                                  journalEntryId: journal.id,
                                  clearingId: clearing.id,
                                  userId: user?.id ?? null,
                              })
                            : null
                    await tx.ficoApClearingAllocation.create({
                        data: {
                            clearingId: clearing.id,
                            debitOpenItemId: allocation.debitOpenItemId,
                            creditOpenItemId: allocation.creditOpenItemId,
                            companyId: dto.companyId,
                            supplierId: dto.supplierId,
                            currencyCode,
                            companyCurrencyAmount: allocation.amount,
                            allocationDate: clearingDate,
                            allocationMode: modeResult.mode,
                            amount: allocation.amount,
                            status: 'CLEARED',
                            residualOpenItemId,
                            createdBy: user?.id ?? null,
                        },
                    })
                }
                const clearedAmounts = this.clearingAmountsByItem(allocations)
                for (const item of currentItems) {
                    const clearedAmount = clearedAmounts.get(item.id)
                    if (!clearedAmount) continue
                    await this.syncOpenItemBalanceFromAllocations(tx, {
                        openItemId: item.id,
                        originalAmount: item.originalAmount,
                        clearingDate,
                    })
                }
                await tx.ficoAccountingAuditLog.create({
                    data: {
                        companyId: dto.companyId,
                        actorId: user?.id ?? null,
                        action: 'AP_CLEARING_POST',
                        entityType: 'FicoApClearing',
                        entityId: clearing.id,
                        newValues: {
                            journalEntryId: journal.id,
                            totalAmount: totalAmount.toString(),
                            allocationCount: allocations.length,
                        },
                    },
                })
            },
        })

        if (journalResult.duplicate) {
            const duplicate = await this.prisma.ficoApClearing.findUnique({
                where: { idempotencyKey },
                select: { id: true, journalEntryId: true, clearingNumber: true },
            })
            if (duplicate) return { ...duplicate, duplicate: true, created: false }
        }
        return {
            id: clearingId,
            journalEntryId: journalResult.journalEntryId,
            documentNumber: journalResult.documentNumber,
            duplicate: journalResult.duplicate,
            created: journalResult.created,
        }
    }

    async reverseClearing(
        clearingId: string,
        dto: ReverseFicoApDocumentDto,
        user: Actor,
        options?: { reset?: boolean },
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const clearing = await this.prisma.ficoApClearing.findUnique({
            where: { id: clearingId },
        })
        if (!clearing || clearing.companyId !== dto.companyId) {
            throw new NotFoundException('AP clearing not found.')
        }
        if (clearing.status === 'REVERSED') {
            return {
                clearingId,
                reversalJournalEntryId: clearing.reversalJournalEntryId,
                duplicate: true,
            }
        }
        const auditAction = options?.reset ? 'AP_CLEARING_RESET' : 'AP_CLEARING_REVERSE'
        const reversal = await this.journal.reverseEntry(
            clearing.journalEntryId,
            {
                companyId: dto.companyId,
                reason: dto.reason,
                postingDate: dto.postingDate,
            },
            { id: user?.id },
            {
                apSubledgerReversal: true,
                afterReverse: async (tx, result) => {
                    const allocations = await tx.ficoApClearingAllocation.findMany({
                        where: { clearingId: clearing.id, status: 'CLEARED' },
                    })
                    const residualParents = await this.reverseResidualTransfersForSource(tx, {
                        clearingId: clearing.id,
                        userId: user?.id ?? null,
                    })
                    const itemIds = [
                        ...new Set([
                            ...allocations.flatMap((allocation) => [
                                allocation.debitOpenItemId,
                                allocation.creditOpenItemId,
                            ]),
                            ...residualParents,
                        ]),
                    ]
                    const items = await this.lockAndLoadOpenItemIds(tx, itemIds)
                    await tx.ficoApClearingAllocation.updateMany({
                        where: { clearingId: clearing.id, status: 'CLEARED' },
                        data: {
                            status: 'REVERSED',
                            reversedAt: new Date(),
                            reversedBy: user?.id ?? null,
                            reversalJournalEntryId: result.reversal.id,
                        },
                    })
                    for (const item of items) {
                        await this.syncOpenItemBalanceFromAllocations(tx, {
                            openItemId: item.id,
                            originalAmount: item.originalAmount,
                        })
                    }
                    await tx.ficoApClearing.update({
                        where: { id: clearing.id },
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
                            action: auditAction,
                            entityType: 'FicoApClearing',
                            entityId: clearing.id,
                            newValues: {
                                reversalJournalEntryId: result.reversal.id,
                                allocationCount: allocations.length,
                                residualTransfersReversed: residualParents.length,
                                reset: options?.reset === true,
                            },
                            reason: dto.reason.trim(),
                        },
                    })
                },
            },
        )
        return { clearingId, ...reversal }
    }

    /** Phase 13 clearing reset — same open-item restore as reverse; distinct audit action. */
    async resetClearing(
        clearingId: string,
        dto: ReverseFicoApDocumentDto,
        user: Actor,
    ) {
        return this.reverseClearing(clearingId, dto, user, { reset: true })
    }

    async reversePayment(
        paymentId: string,
        dto: ReverseFicoApDocumentDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const payment = await this.prisma.ficoApPayment.findUnique({
            where: { id: paymentId },
            include: { journalEntry: true },
        })
        if (!payment || payment.companyId !== dto.companyId) {
            throw new NotFoundException('AP payment not found.')
        }
        if (payment.status === 'REVERSED' || payment.postingStatus === 'REVERSED') {
            return {
                paymentId: payment.id,
                reversalJournalEntryId: payment.reversalJournalEntryId,
                duplicate: true,
            }
        }
        if (!payment.journalEntryId || payment.postingStatus !== 'POSTED') {
            throw new BadRequestException(
                'Only posted AP payments with a journal entry can be reversed. Cancel drafts instead.',
            )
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
                apSubledgerReversal: true,
                afterReverse: async (tx, result) => {
                    const allocations = await tx.ficoApPaymentAllocation.findMany({
                        where: { paymentId: payment.id, status: 'CLEARED' },
                    })
                    const residualParents = await this.reverseResidualTransfersForSource(tx, {
                        paymentId: payment.id,
                        userId: user?.id ?? null,
                    })
                    await this.reverseOnAccountOpenItem(tx, {
                        onAccountOpenItemId: payment.onAccountOpenItemId,
                        userId: user?.id ?? null,
                    })
                    const itemIds = [
                        ...new Set([
                            ...allocations.map((allocation) => allocation.openItemId),
                            ...residualParents,
                        ]),
                    ]
                    for (const openItemId of itemIds) {
                        await tx.$queryRaw`
                            SELECT id FROM fico_ap_open_items
                            WHERE id = ${openItemId}
                            FOR UPDATE
                        `
                    }
                    for (const allocation of allocations) {
                        const openItem = await tx.ficoApOpenItem.findUnique({
                            where: { id: allocation.openItemId },
                        })
                        if (!openItem) {
                            throw new ConflictException('AP open item disappeared during payment reversal.')
                        }
                        await tx.ficoApPaymentAllocation.update({
                            where: { id: allocation.id },
                            data: {
                                status: 'REVERSED',
                                reversedAt: new Date(),
                                reversedBy: user?.id ?? null,
                                reversalJournalEntryId: result.reversal.id,
                            },
                        })
                    }
                    for (const openItemId of itemIds) {
                        const openItem = await tx.ficoApOpenItem.findUnique({
                            where: { id: openItemId },
                        })
                        if (!openItem) continue
                        await this.syncOpenItemBalanceFromAllocations(tx, {
                            openItemId: openItem.id,
                            originalAmount: openItem.originalAmount,
                        })
                    }
                    await tx.ficoApPayment.update({
                        where: { id: payment.id },
                        data: {
                            status: 'REVERSED',
                            postingStatus: 'REVERSED',
                            executionStatus: 'CANCELLED',
                            bankReconStatus:
                                payment.bankReconStatus === 'PENDING_RECONCILIATION'
                                    ? 'NOT_APPLICABLE'
                                    : payment.bankReconStatus,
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
                            action: 'AP_PAYMENT_REVERSE',
                            entityType: 'FicoApPayment',
                            entityId: payment.id,
                            newValues: {
                                reversalJournalEntryId: result.reversal.id,
                                allocationCount: allocations.length,
                                residualTransfersReversed: residualParents.length,
                            },
                            reason: dto.reason.trim(),
                        },
                    })
                },
            },
        )
        return { paymentId, ...reversal }
    }

    async submitPayment(paymentId: string, companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const payment = await this.prisma.ficoApPayment.findFirst({
            where: { id: paymentId, companyId },
        })
        if (!payment) throw new NotFoundException('AP payment not found.')
        if (payment.executionStatus !== 'DRAFT') {
            throw new BadRequestException('Only draft payments can be submitted for approval.')
        }
        return this.prisma.ficoApPayment.update({
            where: { id: paymentId },
            data: {
                executionStatus: 'PENDING_APPROVAL',
                submittedAt: new Date(),
                submittedBy: user?.id ?? null,
            },
        })
    }

    async approvePayment(paymentId: string, companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const payment = await this.prisma.ficoApPayment.findFirst({
            where: { id: paymentId, companyId },
        })
        if (!payment) throw new NotFoundException('AP payment not found.')
        if (!['DRAFT', 'PENDING_APPROVAL'].includes(payment.executionStatus)) {
            throw new BadRequestException('Payment is not awaiting approval.')
        }
        // Approval is not execution and not posting.
        return this.prisma.ficoApPayment.update({
            where: { id: paymentId },
            data: {
                executionStatus: 'APPROVED',
                approvedAt: new Date(),
                approvedBy: user?.id ?? null,
                approvalReference: `APV-${payment.paymentNumber}`,
            },
        })
    }

    async cancelPayment(paymentId: string, companyId: string, reason: string | undefined, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const payment = await this.prisma.ficoApPayment.findFirst({
            where: { id: paymentId, companyId },
            include: { allocations: true },
        })
        if (!payment) throw new NotFoundException('AP payment not found.')
        if (payment.postingStatus === 'POSTED') {
            throw new BadRequestException('Posted payments must be reversed, not cancelled.')
        }
        await this.prisma.$transaction(async (tx) => {
            await tx.ficoApPaymentAllocation.updateMany({
                where: { paymentId, status: 'PLANNED' },
                data: { status: 'REVERSED', reversedAt: new Date() },
            })
            await tx.ficoApPayment.update({
                where: { id: paymentId },
                data: {
                    status: 'CANCELLED',
                    executionStatus: 'CANCELLED',
                    postingStatus: 'NOT_POSTED',
                    reversalReason: reason?.trim() || null,
                },
            })
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId,
                    actorId: user?.id ?? null,
                    action: 'AP_PAYMENT_CANCEL',
                    entityType: 'FicoApPayment',
                    entityId: paymentId,
                    newValues: { executionStatus: 'CANCELLED' },
                    reason: reason?.trim() || null,
                },
            })
        })
        return this.prisma.ficoApPayment.findUnique({ where: { id: paymentId } })
    }

    /** Posts an APPROVED draft payment (approval alone never posts). */
    async postApprovedPayment(paymentId: string, companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const payment = await this.prisma.ficoApPayment.findFirst({
            where: { id: paymentId, companyId },
            include: { allocations: true },
        })
        if (!payment) throw new NotFoundException('AP payment not found.')
        if (payment.executionStatus !== 'APPROVED') {
            throw new BadRequestException(
                'Payment must be approved before posting. Approval does not execute or post by itself.',
            )
        }
        if (payment.postingStatus === 'POSTED') {
            return { id: payment.id, journalEntryId: payment.journalEntryId, duplicate: true }
        }
        const planned = payment.allocations.filter((row) => row.status === 'PLANNED')
        if (!planned.length) {
            throw new BadRequestException('Draft payment has no planned allocations.')
        }
        return this.postPayment(
            {
                companyId,
                supplierId: payment.supplierId,
                paymentDate: payment.paymentDate.toISOString().slice(0, 10),
                postingDate: (payment.postingDate ?? payment.paymentDate).toISOString().slice(0, 10),
                currencyCode: payment.currencyCode,
                exchangeRate: Number(payment.exchangeRate),
                paymentMethodCode: payment.paymentMethodCode ?? undefined,
                bankAccountId: payment.bankAccountId ?? undefined,
                treasuryAccountId: payment.treasuryAccountId ?? undefined,
                branchId: payment.branchId ?? undefined,
                supplierBankApprovalId: payment.supplierBankApprovalId ?? undefined,
                paymentReference: payment.paymentReference ?? undefined,
                bankTransactionReference: payment.bankTransactionReference ?? undefined,
                checkNumber: payment.checkNumber ?? undefined,
                externalPaymentReference: payment.externalPaymentReference ?? undefined,
                withholdingAmount: Number(payment.withholdingAmount),
                discountAmount: Number(payment.discountAmount),
                onAccountAmount: money(payment.onAccountAmount).gt(0)
                    ? Number(payment.onAccountAmount)
                    : undefined,
                paymentProposalId: payment.paymentProposalId ?? undefined,
                draftPaymentId: payment.id,
                idempotencyKey: payment.idempotencyKey,
                allocations: planned.map((row) => ({
                    openItemId: row.openItemId,
                    amount: Number(row.amount),
                })),
            },
            user,
        )
    }

    async reverseDocument(
        documentId: string,
        dto: ReverseFicoApDocumentDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const document = await this.prisma.ficoApDocument.findUnique({
            where: { id: documentId },
            include: { openItem: true },
        })
        if (!document || document.companyId !== dto.companyId) {
            throw new NotFoundException('AP document not found.')
        }
        if (document.status === 'REVERSED') {
            return {
                documentId,
                reversalJournalEntryId: document.reversalJournalEntryId,
                duplicate: true,
            }
        }
        if (document.openItem) {
            const [paymentClearings, internalClearings] = await Promise.all([
                this.prisma.ficoApPaymentAllocation.count({
                    where: { openItemId: document.openItem.id, status: 'CLEARED' },
                }),
                this.prisma.ficoApClearingAllocation.count({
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
                    'Reverse payment or AP net clearing before reversing a supplier AP document.',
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
                apSubledgerReversal: true,
                afterReverse: async (tx, result) => {
                    await tx.ficoApDocument.update({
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
                        await tx.ficoApOpenItem.update({
                            where: { id: document.openItem.id },
                            data: {
                                openAmount: new Decimal(0),
                                status: 'REVERSED',
                                clearedAt: null,
                            },
                        })
                    }
                    if (document.sourceSupplierInvoiceId) {
                        await tx.mmSupplierInvoice.update({
                            where: { id: document.sourceSupplierInvoiceId },
                            data: {
                                lifecycleStatus: 'REVERSED',
                                postingStatus: 'REVERSED',
                                settlementStatus: 'NOT_APPLICABLE',
                                status: 'CANCELLED',
                            },
                        })
                    }
                    await tx.ficoAccountingAuditLog.create({
                        data: {
                            companyId: dto.companyId,
                            actorId: user?.id ?? null,
                            action: 'AP_DOCUMENT_REVERSE',
                            entityType: 'FicoApDocument',
                            entityId: document.id,
                            newValues: {
                                reversalJournalEntryId: result.reversal.id,
                                sourceSupplierInvoiceId:
                                    document.sourceSupplierInvoiceId,
                            },
                            reason: dto.reason.trim(),
                        },
                    })
                },
            },
        )
        return { documentId, ...reversal }
    }

    async listOpenItems(query: FicoApOpenItemQueryDto, user: Actor) {
        await this.access.assertAccess(user, query.companyId)
        const asOfDate = query.asOfDate ? day(query.asOfDate) : day(new Date())
        const statusFilter = parseApOpenItemStatusFilter(query.status)
        const where: Prisma.FicoApOpenItemWhereInput = {
            companyId: query.companyId,
            ...(query.supplierId ? { supplierId: query.supplierId } : {}),
            ...(query.branchId ? { branchId: query.branchId } : {}),
            ...(query.currencyCode
                ? { currencyCode: query.currencyCode.trim().toUpperCase() }
                : {}),
            ...(query.paymentBlocked === undefined
                ? {}
                : { paymentBlocked: query.paymentBlocked }),
            ...(statusFilter ? { status: statusFilter } : {}),
        }
        if (query.overdueOnly) {
            where.dueDate = { ...(where.dueDate as object), lt: asOfDate }
            where.status = statusFilter ?? { in: ['OPEN', 'PARTIALLY_CLEARED'] }
        }
        if (query.dueDateFrom || query.dueDateTo) {
            where.dueDate = {
                ...(typeof where.dueDate === 'object' && where.dueDate
                    ? (where.dueDate as object)
                    : {}),
                ...(query.dueDateFrom ? { gte: day(query.dueDateFrom) } : {}),
                ...(query.dueDateTo ? { lte: day(query.dueDateTo) } : {}),
            }
        }
        if (query.postingDateFrom || query.postingDateTo) {
            where.document = {
                postingDate: {
                    ...(query.postingDateFrom
                        ? { gte: day(query.postingDateFrom) }
                        : {}),
                    ...(query.postingDateTo
                        ? { lte: day(query.postingDateTo) }
                        : {}),
                },
            }
        }

        const items = await this.prisma.ficoApOpenItem.findMany({
            where,
            include: {
                supplier: {
                    select: { id: true, supplierCode: true, supplierName: true },
                },
                branch: { select: { id: true, code: true, name: true } },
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
                        journalEntryId: true,
                        reversalJournalEntryId: true,
                        sourceSupplierInvoiceId: true,
                        sourceSupplierInvoice: {
                            select: {
                                id: true,
                                invoiceNumber: true,
                            },
                        },
                        journalEntry: {
                            select: {
                                id: true,
                                documentNumber: true,
                                status: true,
                            },
                        },
                        reversalJournalEntry: {
                            select: {
                                id: true,
                                documentNumber: true,
                            },
                        },
                    },
                },
                paymentAllocations: {
                    where: { status: 'CLEARED' },
                    select: {
                        id: true,
                        amount: true,
                        status: true,
                        allocationMode: true,
                        residualOpenItemId: true,
                        allocationDate: true,
                        createdBy: true,
                        createdAt: true,
                        payment: {
                            select: {
                                id: true,
                                paymentNumber: true,
                                paymentDate: true,
                                status: true,
                                journalEntryId: true,
                            },
                        },
                    },
                    orderBy: { createdAt: 'asc' },
                },
                debitClearingAllocations: {
                    where: { status: 'CLEARED' },
                    select: {
                        id: true,
                        amount: true,
                        status: true,
                        allocationMode: true,
                        residualOpenItemId: true,
                        allocationDate: true,
                        createdBy: true,
                        createdAt: true,
                        clearing: {
                            select: {
                                id: true,
                                clearingNumber: true,
                                clearingDate: true,
                                status: true,
                                journalEntryId: true,
                            },
                        },
                    },
                    orderBy: { createdAt: 'asc' },
                },
                creditClearingAllocations: {
                    where: { status: 'CLEARED' },
                    select: {
                        id: true,
                        amount: true,
                        status: true,
                        allocationMode: true,
                        residualOpenItemId: true,
                        allocationDate: true,
                        createdBy: true,
                        createdAt: true,
                        clearing: {
                            select: {
                                id: true,
                                clearingNumber: true,
                                clearingDate: true,
                                status: true,
                                journalEntryId: true,
                            },
                        },
                    },
                    orderBy: { createdAt: 'asc' },
                },
                residualTransfersFrom: {
                    where: { status: 'CLEARED' },
                    select: {
                        id: true,
                        amount: true,
                        status: true,
                        transferDate: true,
                        toOpenItemId: true,
                        sourcePaymentId: true,
                        sourceClearingId: true,
                        createdBy: true,
                        createdAt: true,
                    },
                    orderBy: { createdAt: 'asc' },
                },
                residualChildren: {
                    select: {
                        id: true,
                        originalAmount: true,
                        openAmount: true,
                        status: true,
                        itemType: true,
                    },
                },
            },
            orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
        })

        return items.map((item) => this.enrichOpenItemRow(item, asOfDate))
    }

    /** Phase 13 — complete clearing / allocation history for one open item (includes reversals). */
    async getOpenItemClearingHistory(
        openItemId: string,
        companyId: string,
        user: Actor,
    ) {
        await this.access.assertAccess(user, companyId)
        const item = await this.prisma.ficoApOpenItem.findFirst({
            where: { id: openItemId, companyId },
            include: {
                supplier: {
                    select: { id: true, supplierCode: true, supplierName: true },
                },
                document: {
                    select: {
                        id: true,
                        documentType: true,
                        referenceNumber: true,
                        journalEntryId: true,
                        status: true,
                    },
                },
                paymentAllocations: {
                    include: {
                        payment: {
                            select: {
                                id: true,
                                paymentNumber: true,
                                paymentDate: true,
                                status: true,
                                journalEntryId: true,
                                reversalJournalEntryId: true,
                                createdBy: true,
                                reversedBy: true,
                            },
                        },
                    },
                    orderBy: { createdAt: 'asc' },
                },
                debitClearingAllocations: {
                    include: {
                        clearing: {
                            select: {
                                id: true,
                                clearingNumber: true,
                                clearingDate: true,
                                status: true,
                                journalEntryId: true,
                                reversalJournalEntryId: true,
                                createdBy: true,
                                reversedBy: true,
                            },
                        },
                    },
                    orderBy: { createdAt: 'asc' },
                },
                creditClearingAllocations: {
                    include: {
                        clearing: {
                            select: {
                                id: true,
                                clearingNumber: true,
                                clearingDate: true,
                                status: true,
                                journalEntryId: true,
                                reversalJournalEntryId: true,
                                createdBy: true,
                                reversedBy: true,
                            },
                        },
                    },
                    orderBy: { createdAt: 'asc' },
                },
                residualTransfersFrom: {
                    orderBy: { createdAt: 'asc' },
                },
                residualTransfersTo: {
                    orderBy: { createdAt: 'asc' },
                },
                residualChildren: {
                    select: {
                        id: true,
                        originalAmount: true,
                        openAmount: true,
                        status: true,
                        parentOpenItemId: true,
                    },
                },
            },
        })
        if (!item) throw new NotFoundException('AP open item not found.')

        const events = [
            ...item.paymentAllocations.map((row) => ({
                kind: 'PAYMENT' as const,
                id: row.id,
                amount: money(row.amount).toString(),
                status: row.status,
                allocationMode: row.allocationMode,
                date: row.allocationDate ?? row.payment?.paymentDate ?? row.createdAt,
                reference: row.payment?.paymentNumber ?? null,
                clearingDocumentReference: row.payment?.paymentNumber ?? null,
                journalEntryId: row.payment?.journalEntryId ?? null,
                reversalJournalEntryId:
                    row.reversalJournalEntryId ??
                    row.payment?.reversalJournalEntryId ??
                    null,
                residualOpenItemId: row.residualOpenItemId,
                createdBy: row.createdBy ?? row.payment?.createdBy ?? null,
                reversedBy: row.reversedBy ?? row.payment?.reversedBy ?? null,
                reversedAt: row.reversedAt,
            })),
            ...item.debitClearingAllocations.map((row) => ({
                kind: 'CLEARING' as const,
                role: 'DEBIT' as const,
                id: row.id,
                amount: money(row.amount).toString(),
                status: row.status,
                allocationMode: row.allocationMode,
                date: row.allocationDate ?? row.clearing?.clearingDate ?? row.createdAt,
                reference: row.clearing?.clearingNumber ?? null,
                clearingDocumentReference: row.clearing?.clearingNumber ?? null,
                journalEntryId: row.clearing?.journalEntryId ?? null,
                reversalJournalEntryId:
                    row.reversalJournalEntryId ??
                    row.clearing?.reversalJournalEntryId ??
                    null,
                residualOpenItemId: row.residualOpenItemId,
                createdBy: row.createdBy ?? row.clearing?.createdBy ?? null,
                reversedBy: row.reversedBy ?? row.clearing?.reversedBy ?? null,
                reversedAt: row.reversedAt,
            })),
            ...item.creditClearingAllocations.map((row) => ({
                kind: 'CLEARING' as const,
                role: 'CREDIT' as const,
                id: row.id,
                amount: money(row.amount).toString(),
                status: row.status,
                allocationMode: row.allocationMode,
                date: row.allocationDate ?? row.clearing?.clearingDate ?? row.createdAt,
                reference: row.clearing?.clearingNumber ?? null,
                clearingDocumentReference: row.clearing?.clearingNumber ?? null,
                journalEntryId: row.clearing?.journalEntryId ?? null,
                reversalJournalEntryId:
                    row.reversalJournalEntryId ??
                    row.clearing?.reversalJournalEntryId ??
                    null,
                residualOpenItemId: row.residualOpenItemId,
                createdBy: row.createdBy ?? row.clearing?.createdBy ?? null,
                reversedBy: row.reversedBy ?? row.clearing?.reversedBy ?? null,
                reversedAt: row.reversedAt,
            })),
            ...item.residualTransfersFrom.map((row) => ({
                kind: 'RESIDUAL_OUT' as const,
                id: row.id,
                amount: money(row.amount).toString(),
                status: row.status,
                allocationMode: 'RESIDUAL_ITEM' as const,
                date: row.transferDate,
                reference: row.toOpenItemId,
                clearingDocumentReference: null as string | null,
                journalEntryId: null as string | null,
                residualOpenItemId: row.toOpenItemId,
                createdBy: row.createdBy,
                reversedBy: row.reversedBy,
                reversedAt: row.reversedAt,
                sourcePaymentId: row.sourcePaymentId,
                sourceClearingId: row.sourceClearingId,
            })),
            ...item.residualTransfersTo.map((row) => ({
                kind: 'RESIDUAL_IN' as const,
                id: row.id,
                amount: money(row.amount).toString(),
                status: row.status,
                allocationMode: 'RESIDUAL_ITEM' as const,
                date: row.transferDate,
                reference: row.fromOpenItemId,
                clearingDocumentReference: null as string | null,
                journalEntryId: null as string | null,
                residualOpenItemId: row.toOpenItemId,
                createdBy: row.createdBy,
                reversedBy: row.reversedBy,
                reversedAt: row.reversedAt,
                sourcePaymentId: row.sourcePaymentId,
                sourceClearingId: row.sourceClearingId,
            })),
        ].sort(
            (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
        )

        return {
            openItem: {
                id: item.id,
                companyId: item.companyId,
                supplierId: item.supplierId,
                supplier: item.supplier,
                document: item.document,
                itemType: item.itemType,
                direction: item.direction,
                originalAmount: money(item.originalAmount).toString(),
                openAmount: money(item.openAmount).toString(),
                currencyCode: item.currencyCode,
                status: item.status,
                parentOpenItemId: item.parentOpenItemId,
                residualChildren: item.residualChildren.map((child) => ({
                    ...child,
                    originalAmount: money(child.originalAmount).toString(),
                    openAmount: money(child.openAmount).toString(),
                })),
            },
            events,
        }
    }

    async getAging(companyId: string, asOf: string | undefined, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const asOfDate = day(asOf ?? new Date())
        const items = await this.prisma.ficoApOpenItem.findMany({
            where: {
                companyId,
                status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
            },
            include: {
                supplier: { select: { id: true, supplierCode: true, supplierName: true } },
                reconciliationAccount: {
                    select: { id: true, accountCode: true, accountName: true },
                },
            },
            orderBy: { dueDate: 'asc' },
        })
        const buckets = {
            current: new Decimal(0),
            days1To30: new Decimal(0),
            days31To60: new Decimal(0),
            days61To90: new Decimal(0),
            over90: new Decimal(0),
            supplierCredits: new Decimal(0),
        }
        const rows = items.map((item) => {
            const amount = money(item.openAmount)
            const signed = item.direction === 'DEBIT' ? amount.negated() : amount
            const anchor = item.dueDate ?? item.baselineDate
            const overdueDays = Math.max(
                0,
                Math.floor((asOfDate.getTime() - anchor.getTime()) / 86_400_000),
            )
            if (item.direction === 'DEBIT') buckets.supplierCredits = buckets.supplierCredits.plus(amount)
            else if (overdueDays === 0) buckets.current = buckets.current.plus(amount)
            else if (overdueDays <= 30) buckets.days1To30 = buckets.days1To30.plus(amount)
            else if (overdueDays <= 60) buckets.days31To60 = buckets.days31To60.plus(amount)
            else if (overdueDays <= 90) buckets.days61To90 = buckets.days61To90.plus(amount)
            else buckets.over90 = buckets.over90.plus(amount)
            return { ...item, overdueDays, signedOpenAmount: signed }
        })
        const totalPayable = rows.reduce(
            (total, item) => total.plus(item.signedOpenAmount),
            new Decimal(0),
        )
        return { asOfDate, buckets, totalPayable, items: rows }
    }

    async getSupplierStatement(query: FicoApStatementQueryDto, user: Actor) {
        await this.access.assertAccess(user, query.companyId)
        const from = query.fromDate ? day(query.fromDate) : undefined
        const to = query.toDate ? day(query.toDate) : undefined
        const dateRange =
            from || to
                ? {
                      gte: from,
                      lte: to,
                  }
                : undefined
        const [supplier, documents, payments, clearings, openItems] = await Promise.all([
            this.prisma.mmSupplier.findFirst({
                where: { id: query.supplierId, deletedAt: null },
                select: { id: true, supplierCode: true, supplierName: true },
            }),
            this.prisma.ficoApDocument.findMany({
                where: {
                    companyId: query.companyId,
                    supplierId: query.supplierId,
                    ...(dateRange ? { postingDate: dateRange } : {}),
                },
                include: {
                    journalEntry: { select: { id: true, documentNumber: true, status: true } },
                    reversalJournalEntry: { select: { id: true, documentNumber: true } },
                    openItem: { select: { id: true, openAmount: true, status: true, direction: true } },
                },
                orderBy: [{ postingDate: 'asc' }, { createdAt: 'asc' }],
            }),
            this.prisma.ficoApPayment.findMany({
                where: {
                    companyId: query.companyId,
                    supplierId: query.supplierId,
                    ...(dateRange ? { paymentDate: dateRange } : {}),
                },
                include: {
                    journalEntry: { select: { id: true, documentNumber: true, status: true } },
                    reversalJournalEntry: { select: { id: true, documentNumber: true } },
                },
                orderBy: [{ paymentDate: 'asc' }, { createdAt: 'asc' }],
            }),
            this.prisma.ficoApClearing.findMany({
                where: {
                    companyId: query.companyId,
                    supplierId: query.supplierId,
                    ...(dateRange ? { clearingDate: dateRange } : {}),
                },
                include: {
                    journalEntry: { select: { id: true, documentNumber: true, status: true } },
                },
                orderBy: [{ clearingDate: 'asc' }, { createdAt: 'asc' }],
            }),
            this.prisma.ficoApOpenItem.findMany({
                where: { companyId: query.companyId, supplierId: query.supplierId },
                include: {
                    document: {
                        select: {
                            id: true,
                            referenceNumber: true,
                            documentType: true,
                            postingDate: true,
                        },
                    },
                },
                orderBy: { dueDate: 'asc' },
            }),
        ])
        if (!supplier) throw new NotFoundException('Supplier not found.')

        let priorBalance = new Decimal(0)
        if (from) {
            const [priorDocs, priorPayments] = await Promise.all([
                this.prisma.ficoApDocument.findMany({
                    where: {
                        companyId: query.companyId,
                        supplierId: query.supplierId,
                        status: 'POSTED',
                        postingDate: { lt: from },
                    },
                    select: { documentType: true, liabilityAmount: true },
                }),
                this.prisma.ficoApPayment.findMany({
                    where: {
                        companyId: query.companyId,
                        supplierId: query.supplierId,
                        status: 'POSTED',
                        paymentDate: { lt: from },
                    },
                    select: { totalAmount: true },
                }),
            ])
            for (const doc of priorDocs) {
                if (doc.documentType === 'CREDIT_MEMO' || doc.documentType === 'ADVANCE') {
                    priorBalance = priorBalance.minus(money(doc.liabilityAmount))
                } else {
                    priorBalance = priorBalance.plus(money(doc.liabilityAmount))
                }
            }
            for (const pay of priorPayments) {
                priorBalance = priorBalance.minus(money(pay.totalAmount))
            }
        }

        const rawEntries: Array<{
            id: string
            kind: 'DOCUMENT' | 'PAYMENT' | 'CLEARING'
            date: Date
            createdAt: Date
            documentType: string
            reference: string | null
            journalEntryId: string
            journalNumber: string | null
            status: string
            currencyCode: string
            debit: Decimal
            credit: Decimal
        }> = []

        for (const doc of documents) {
            const amt = money(doc.liabilityAmount)
            const isCreditIncrease =
                doc.documentType === 'INVOICE' ||
                doc.documentType === 'DEBIT_ADJUSTMENT' ||
                doc.documentType === 'OPENING_BALANCE'
            rawEntries.push({
                id: doc.id,
                kind: 'DOCUMENT',
                date: doc.postingDate,
                createdAt: doc.createdAt,
                documentType: doc.documentType,
                reference: doc.referenceNumber,
                journalEntryId: doc.journalEntryId,
                journalNumber: doc.journalEntry?.documentNumber ?? null,
                status: doc.status,
                currencyCode: doc.currencyCode,
                debit: doc.status === 'POSTED' && !isCreditIncrease ? amt : new Decimal(0),
                credit: doc.status === 'POSTED' && isCreditIncrease ? amt : new Decimal(0),
            })
        }
        for (const payment of payments) {
            const amt = money(payment.totalAmount)
            rawEntries.push({
                id: payment.id,
                kind: 'PAYMENT',
                date: payment.paymentDate,
                createdAt: payment.createdAt,
                documentType: 'PAYMENT',
                reference: payment.paymentReference ?? payment.paymentNumber,
                journalEntryId: payment.journalEntryId ?? '',
                journalNumber: payment.journalEntry?.documentNumber ?? null,
                status: payment.status,
                currencyCode: payment.currencyCode,
                debit: payment.status === 'POSTED' ? amt : new Decimal(0),
                credit: new Decimal(0),
            })
        }
        for (const clearing of clearings) {
            rawEntries.push({
                id: clearing.id,
                kind: 'CLEARING',
                date: clearing.clearingDate,
                createdAt: clearing.createdAt,
                documentType: 'AP_CLEARING',
                reference: clearing.reference ?? clearing.clearingNumber,
                journalEntryId: clearing.journalEntryId,
                journalNumber: clearing.journalEntry?.documentNumber ?? null,
                status: clearing.status,
                currencyCode: clearing.currencyCode,
                debit: new Decimal(0),
                credit: new Decimal(0),
            })
        }

        rawEntries.sort(
            (a, b) =>
                a.date.getTime() - b.date.getTime() ||
                a.createdAt.getTime() - b.createdAt.getTime(),
        )
        let running = priorBalance
        let totalDebits = new Decimal(0)
        let totalCredits = new Decimal(0)
        const entries = rawEntries.map((row) => {
            running = running.plus(row.credit).minus(row.debit)
            totalDebits = totalDebits.plus(row.debit)
            totalCredits = totalCredits.plus(row.credit)
            return {
                ...row,
                runningBalance: running,
            }
        })

        let openPayableBalance = new Decimal(0)
        let openCreditBalance = new Decimal(0)
        for (const item of openItems) {
            if (!['OPEN', 'PARTIALLY_CLEARED'].includes(item.status)) continue
            if (item.direction === 'DEBIT') {
                openCreditBalance = openCreditBalance.plus(money(item.openAmount))
            } else {
                openPayableBalance = openPayableBalance.plus(money(item.openAmount))
            }
        }

        return {
            supplier,
            companyId: query.companyId,
            documents,
            payments,
            clearings,
            openItems,
            entries,
            summary: {
                openingBalance: priorBalance,
                totalDebits,
                totalCredits,
                closingBalance: running,
                openPayableBalance,
                openCreditBalance,
                netOpenBalance: openPayableBalance.minus(openCreditBalance),
            },
        }
    }

    async reconcileToGeneralLedger(companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const accounts = await this.prisma.ficoGlAccount.findMany({
            where: { isReconciliationAccount: true, reconciliationType: 'AP' },
            select: { id: true, accountCode: true, accountName: true },
        })
        const accountIds = accounts.map((account) => account.id)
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
            this.prisma.ficoApOpenItem.findMany({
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
                money(row._sum.creditAmount).minus(money(row._sum.debitAmount)),
            ]),
        )
        const subledgerMap = new Map<string, Decimal>()
        for (const item of items) {
            if (!item.reconciliationAccountId) continue
            const signed = item.direction === 'DEBIT'
                ? money(item.openAmount).negated()
                : money(item.openAmount)
            subledgerMap.set(
                item.reconciliationAccountId,
                (subledgerMap.get(item.reconciliationAccountId) ?? new Decimal(0)).plus(signed),
            )
        }
        const rows = accounts.map((account) => {
            const generalLedgerBalance = ledgerMap.get(account.id) ?? new Decimal(0)
            const subledgerBalance = subledgerMap.get(account.id) ?? new Decimal(0)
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
            difference: rows.reduce((total, row) => total.plus(row.difference), new Decimal(0)),
            reconciled: rows.every((row) => row.difference.abs().lte(MONEY_TOLERANCE)),
        }
    }

    /** Company AP dashboard — all totals derived from live subledger and journal data. */
    async getDashboard(query: FicoApDashboardQueryDto, user: Actor) {
        await this.access.assertAccess(user, query.companyId)
        const asOfDate = day(query.asOfDate ?? new Date())
        const fromDate = query.fromDate ? day(query.fromDate) : null
        const toDate = query.toDate ? day(query.toDate) : null

        const settings = await this.prisma.ficoCompanyAccountingSettings.findUnique({
            where: { companyId: query.companyId },
            select: { baseCurrency: true },
        })
        const baseCurrency = settings?.baseCurrency ?? 'PHP'

        const [openItems, blockedDocumentCount, paymentAggregate, postingExceptions, aging] =
            await Promise.all([
                this.prisma.ficoApOpenItem.findMany({
                    where: {
                        companyId: query.companyId,
                        status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
                    },
                    select: {
                        openAmount: true,
                        direction: true,
                        dueDate: true,
                        baselineDate: true,
                        paymentBlocked: true,
                        itemType: true,
                        currencyCode: true,
                    },
                }),
                this.prisma.ficoApDocument.count({
                    where: {
                        companyId: query.companyId,
                        status: 'POSTED',
                        paymentBlocked: true,
                        documentType: {
                            in: [
                                'INVOICE',
                                'EXPENSE_INVOICE',
                                'NON_PO_INVOICE',
                                'DEBIT_ADJUSTMENT',
                            ],
                        },
                    },
                }),
                fromDate && toDate
                    ? this.prisma.ficoApPayment.aggregate({
                          where: {
                              companyId: query.companyId,
                              status: 'POSTED',
                              paymentDate: { gte: fromDate, lte: toDate },
                          },
                          _sum: { totalAmount: true },
                          _count: true,
                      })
                    : Promise.resolve({ _sum: { totalAmount: null }, _count: 0 }),
                this.prisma.mmAccountingEvent.count({
                    where: {
                        companyId: query.companyId,
                        eventType: 'SupplierInvoiceMatched',
                        status: { in: ['FAILED', 'DEAD_LETTER', 'PENDING'] },
                    },
                }),
                this.getAging(query.companyId, asOfDate.toISOString().slice(0, 10), user),
            ])

        let totalOutstanding = new Decimal(0)
        let totalOverdue = new Decimal(0)
        let supplierAdvanceBalance = new Decimal(0)
        let dueWithin7Days = new Decimal(0)
        let dueWithin30Days = new Decimal(0)
        let blockedOpenItemCount = 0

        for (const item of openItems) {
            const amount = money(item.openAmount)
            if (item.paymentBlocked) blockedOpenItemCount += 1

            if (item.direction === 'DEBIT') {
                if (item.itemType === 'ADVANCE' || item.itemType === 'CREDIT_MEMO') {
                    supplierAdvanceBalance = supplierAdvanceBalance.plus(amount)
                }
                continue
            }

            totalOutstanding = totalOutstanding.plus(amount)
            const anchor = item.dueDate ?? item.baselineDate
            const daysUntilDue = Math.floor(
                (anchor.getTime() - asOfDate.getTime()) / 86_400_000,
            )
            const overdueDays = Math.max(
                0,
                Math.floor((asOfDate.getTime() - anchor.getTime()) / 86_400_000),
            )
            if (overdueDays > 0) {
                totalOverdue = totalOverdue.plus(amount)
            }
            if (daysUntilDue >= 0 && daysUntilDue <= 7) {
                dueWithin7Days = dueWithin7Days.plus(amount)
            }
            if (daysUntilDue >= 0 && daysUntilDue <= 30) {
                dueWithin30Days = dueWithin30Days.plus(amount)
            }
        }

        return {
            companyId: query.companyId,
            baseCurrency,
            asOfDate,
            fromDate,
            toDate,
            totalOutstanding: totalOutstanding.toString(),
            totalOverdue: totalOverdue.toString(),
            dueWithin7Days: dueWithin7Days.toString(),
            dueWithin30Days: dueWithin30Days.toString(),
            paymentsInPeriodAmount: money(paymentAggregate._sum.totalAmount).toString(),
            paymentsInPeriodCount: paymentAggregate._count,
            blockedInvoices: blockedDocumentCount,
            blockedOpenItems: blockedOpenItemCount,
            supplierAdvanceBalance: supplierAdvanceBalance.toString(),
            postingExceptions,
            agingBuckets: {
                current: aging.buckets.current.toString(),
                days1To30: aging.buckets.days1To30.toString(),
                days31To60: aging.buckets.days31To60.toString(),
                days61To90: aging.buckets.days61To90.toString(),
                over90: aging.buckets.over90.toString(),
                supplierCredits: aging.buckets.supplierCredits.toString(),
            },
            totalPayable: aging.totalPayable.toString(),
        }
    }

    /** Open supplier liabilities grouped for payment proposal selection (no financial posting). */
    async getPaymentProposals(companyId: string, asOfDate: string | undefined, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const asOf = day(asOfDate ?? new Date())
        const items = await this.prisma.ficoApOpenItem.findMany({
            where: {
                companyId,
                status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
                direction: 'CREDIT',
                paymentBlocked: false,
            },
            include: {
                supplier: { select: { id: true, supplierCode: true, supplierName: true } },
                document: {
                    select: {
                        id: true,
                        referenceNumber: true,
                        documentType: true,
                        journalEntryId: true,
                    },
                },
            },
            orderBy: [{ supplierId: 'asc' }, { dueDate: 'asc' }],
        })

        type ProposalRow = {
            supplierId: string
            supplier: { id: string; supplierCode: string; supplierName: string }
            currencyCode: string
            totalOpenAmount: Decimal
            overdueAmount: Decimal
            itemCount: number
            earliestDueDate: Date | null
            items: typeof items
        }

        const map = new Map<string, ProposalRow>()
        for (const item of items) {
            const key = `${item.supplierId}:${item.currencyCode}`
            const amount = money(item.openAmount)
            const anchor = item.dueDate ?? item.baselineDate
            const overdueDays = Math.max(
                0,
                Math.floor((asOf.getTime() - anchor.getTime()) / 86_400_000),
            )
            const overdueAmount = overdueDays > 0 ? amount : new Decimal(0)
            const existing = map.get(key)
            if (existing) {
                existing.totalOpenAmount = existing.totalOpenAmount.plus(amount)
                existing.overdueAmount = existing.overdueAmount.plus(overdueAmount)
                existing.itemCount += 1
                existing.items.push(item)
                if (
                    item.dueDate &&
                    (!existing.earliestDueDate || item.dueDate < existing.earliestDueDate)
                ) {
                    existing.earliestDueDate = item.dueDate
                }
            } else {
                map.set(key, {
                    supplierId: item.supplierId,
                    supplier: item.supplier,
                    currencyCode: item.currencyCode,
                    totalOpenAmount: amount,
                    overdueAmount,
                    itemCount: 1,
                    earliestDueDate: item.dueDate,
                    items: [item],
                })
            }
        }

        return [...map.values()]
            .sort((a, b) => b.totalOpenAmount.minus(a.totalOpenAmount).toNumber())
            .map((row) => ({
                supplierId: row.supplierId,
                supplier: row.supplier,
                currencyCode: row.currencyCode,
                totalOpenAmount: row.totalOpenAmount.toString(),
                overdueAmount: row.overdueAmount.toString(),
                itemCount: row.itemCount,
                earliestDueDate: row.earliestDueDate,
                items: row.items.map((item) => ({
                    id: item.id,
                    openAmount: money(item.openAmount).toString(),
                    dueDate: item.dueDate,
                    itemType: item.itemType,
                    document: item.document,
                })),
            }))
    }

    private async assertUniqueSupplierInvoiceReference(
        companyId: string,
        supplierId: string,
        supplierInvoiceNumber: string,
        excludeMmSupplierInvoiceId?: string,
    ) {
        const reference = supplierInvoiceNumber.trim()
        if (!reference) {
            throw new BadRequestException('Supplier invoice number is required.')
        }
        const [apDuplicate, mmDuplicate] = await Promise.all([
            this.prisma.ficoApDocument.findFirst({
                where: {
                    companyId,
                    supplierId,
                    referenceNumber: { equals: reference, mode: 'insensitive' },
                    status: 'POSTED',
                    documentType: {
                        in: ['INVOICE', 'EXPENSE_INVOICE', 'NON_PO_INVOICE'],
                    },
                },
                select: { id: true, referenceNumber: true },
            }),
            this.prisma.mmSupplierInvoice.findFirst({
                where: {
                    companyId,
                    supplierId,
                    invoiceNumber: { equals: reference, mode: 'insensitive' },
                    status: { notIn: ['CANCELLED', 'REJECTED', 'DRAFT'] },
                    ...(excludeMmSupplierInvoiceId
                        ? { id: { not: excludeMmSupplierInvoiceId } }
                        : {}),
                },
                select: { id: true, invoiceNumber: true },
            }),
        ])
        if (apDuplicate || mmDuplicate) {
            throw new ConflictException(
                `Supplier invoice number ${reference} already exists for this supplier and company.`,
            )
        }
    }

    private async composeApAdjustmentPlan(input: {
        companyId: string
        supplierId: string
        branchId?: string | null
        documentType: 'CREDIT_MEMO' | 'DEBIT_ADJUSTMENT' | 'ADVANCE' | 'OPENING_BALANCE'
        documentDate: Date
        postingDate: Date
        baselineDate: Date
        dueDate: Date | null
        currencyCode: string
        amount: Decimal
        taxAmount?: Decimal
        taxCodeId?: string | null
        referenceNumber: string | null
        reasonCode?: string | null
        memoOrigin?: string | null
        reason: string | null
        referencedDocumentId?: string | null
        supplierReturnId?: string | null
        overrideEligible?: boolean
        overrideEligibleApprovedBy?: string | null
        overrideEligibleReason?: string | null
        paymentBlocked: boolean
        idempotencyKey: string
        paymentMethodCode?: string | null
        bankAccountId?: string | null
        historicalBackpostingRunId?: string
        allowBlockedSupplier?: boolean
        user: Actor
        previewOnly?: boolean
    }) {
        if (!input.amount.gt(0)) {
            throw new BadRequestException('AP document amount must be greater than zero.')
        }
        const supplier = await this.prisma.mmSupplier.findFirst({
            where: { id: input.supplierId, deletedAt: null },
            include: { paymentTerms: true },
        })
        if (!supplier) throw new NotFoundException('Supplier not found.')

        const companyAccount = await this.prisma.ficoSupplierCompanyAccount.findUnique({
            where: {
                supplierId_companyId: {
                    supplierId: input.supplierId,
                    companyId: input.companyId,
                },
            },
            include: { paymentTerms: true },
        })
        if (!input.allowBlockedSupplier) {
            if (companyAccount?.status !== undefined && companyAccount.status !== 'ACTIVE') {
                throw new BadRequestException(
                    'Supplier accounting master is inactive for this company.',
                )
            }
            if (companyAccount?.postingBlocked) {
                throw new BadRequestException(
                    'Supplier accounting master has a posting block for this company.',
                )
            }
        }
        this.assertSupplierTransactionCurrency(companyAccount, input.currencyCode)
        const supplierAccountGroup =
            companyAccount?.supplierAccountGroup?.trim() || 'STANDARD'
        const reconciliation = await this.resolveReconciliationAccount({
            companyId: input.companyId,
            currencyCode: input.currencyCode,
            postingDate: input.postingDate,
            supplierAccountGroup,
            configuredAccountId: companyAccount?.reconciliationAccountId ?? null,
        })

        let reasonDef: ApAdjustmentReasonDefinition | null = null
        let memoOrigin: ApMemoOrigin | null = null
        let offsetRoute: ApOffsetRoute | null = null
        let referencedDocumentId: string | null = input.referencedDocumentId ?? null
        let supplierReturnId: string | null = input.supplierReturnId ?? null
        let eligible: {
            required: boolean
            eligibleAmount: string | null
            priorAdjustments: string
            exceeds: boolean
            overrideApplied: boolean
        } = {
            required: false,
            eligibleAmount: null,
            priorAdjustments: '0',
            exceeds: false,
            overrideApplied: false,
        }

        if (
            input.documentType === 'CREDIT_MEMO' ||
            input.documentType === 'DEBIT_ADJUSTMENT'
        ) {
            try {
                reasonDef = resolveApAdjustmentReason(
                    input.documentType,
                    input.reasonCode,
                )
                memoOrigin = resolveApMemoOrigin({
                    documentType: input.documentType,
                    memoOrigin: input.memoOrigin,
                })
            } catch (error) {
                throw new BadRequestException(
                    error instanceof Error ? error.message : 'Invalid adjustment reason.',
                )
            }
            offsetRoute = reasonDef!.offsetRoute
            if (reasonDef!.requiresDetailReason && !input.reason?.trim()) {
                throw new BadRequestException(
                    `Reason detail is required for adjustment reason ${reasonDef!.code}.`,
                )
            }
            if (reasonDef!.requiresReferencedDocument && !referencedDocumentId) {
                throw new BadRequestException(
                    `Original invoice reference (referencedDocumentId) is required for ${reasonDef!.code}.`,
                )
            }
            if (reasonDef!.requiresSupplierReturn) {
                if (!supplierReturnId) {
                    throw new BadRequestException(
                        'Posted supplier return (supplierReturnId) is required for RETURNED_GOODS credit memos.',
                    )
                }
                const supplierReturn = await this.prisma.mmSupplierReturn.findFirst({
                    where: {
                        id: supplierReturnId,
                        companyId: input.companyId,
                        supplierId: input.supplierId,
                        status: { in: ['POSTED', 'CLOSED', 'COMPLETED'] },
                    },
                    select: { id: true, returnNumber: true, estimatedValue: true },
                })
                if (!supplierReturn) {
                    throw new BadRequestException(
                        'Supplier return must be posted for this company/supplier before a return credit memo can be created.',
                    )
                }
            }
            if (referencedDocumentId) {
                eligible = await this.assertAdjustmentEligibleAmount({
                    companyId: input.companyId,
                    supplierId: input.supplierId,
                    referencedDocumentId,
                    currencyCode: input.currencyCode,
                    requestedAmount: input.amount.plus(money(input.taxAmount ?? 0)),
                    overrideEligible: input.overrideEligible === true,
                    overrideEligibleApprovedBy: input.overrideEligibleApprovedBy ?? null,
                    overrideEligibleReason: input.overrideEligibleReason ?? null,
                    actorUserId: input.user?.id ?? null,
                })
            }
        }

        const tax = await this.resolvePurchaseTax({
            taxCodeId: input.taxCodeId ?? null,
            companyId: input.companyId,
            postingDate: input.postingDate,
            currencyCode: input.currencyCode,
            grossAmount: input.amount.plus(money(input.taxAmount ?? 0)),
            sourceTaxAmount: money(input.taxAmount ?? 0),
        })
        const netAmount =
            input.documentType === 'ADVANCE' || input.documentType === 'OPENING_BALANCE'
                ? input.amount
                : tax.taxCodeId
                  ? tax.netAmount
                  : input.amount
        const taxAmount =
            input.documentType === 'ADVANCE' || input.documentType === 'OPENING_BALANCE'
                ? new Decimal(0)
                : tax.taxAmount
        const grossAmount = netAmount.plus(taxAmount)
        const liabilityAmount = grossAmount

        let counterAccount: {
            glAccountId: string
            accountCode: string
            mappingSource?: string
        }
        let openItemAccount = reconciliation
        let journalLines: Array<{
            glAccountId: string
            debit: Decimal
            credit: Decimal
            description: string
        }>
        const previewLines: Array<{
            transactionKey: string
            glAccountId: string
            accountCode: string
            accountName: string
            debit: string
            credit: string
            description: string
        }> = []

        const pushPreview = async (
            glAccountId: string,
            transactionKey: string,
            debit: Decimal,
            credit: Decimal,
            description: string,
        ) => {
            const account = await this.prisma.ficoGlAccount.findUnique({
                where: { id: glAccountId },
                select: { id: true, accountCode: true, accountName: true },
            })
            if (!account) {
                throw new BadRequestException(
                    `Resolved G/L account missing for ${transactionKey}.`,
                )
            }
            previewLines.push({
                transactionKey,
                glAccountId: account.id,
                accountCode: account.accountCode,
                accountName: account.accountName,
                debit: debit.toFixed(4),
                credit: credit.toFixed(4),
                description,
            })
        }

        if (input.documentType === 'ADVANCE') {
            counterAccount = await this.resolveSingleRuleLine({
                companyId: input.companyId,
                postingDate: input.postingDate,
                currencyCode: input.currencyCode,
                transactionKeyCode: 'SUPPLIER_ADVANCE',
                transactionType: 'SUPPLIER_ADVANCE',
                side: 'DEBIT',
                supplierAccountGroup,
                purpose: 'supplier advance asset',
            })
            const bank = await this.resolveSingleRuleLine({
                companyId: input.companyId,
                postingDate: input.postingDate,
                currencyCode: input.currencyCode,
                transactionKeyCode: 'BANK_ACCOUNT',
                transactionType: 'SUPPLIER_PAYMENT',
                side: 'CREDIT',
                supplierAccountGroup,
                paymentMethodCode: input.paymentMethodCode ?? null,
                bankAccountId: input.bankAccountId ?? null,
                purpose: 'supplier advance bank account',
            })
            openItemAccount = {
                glAccountId: counterAccount.glAccountId,
                accountCode: counterAccount.accountCode,
            }
            journalLines = [
                {
                    glAccountId: counterAccount.glAccountId,
                    debit: liabilityAmount,
                    credit: new Decimal(0),
                    description: 'Supplier advance / down payment',
                },
                {
                    glAccountId: bank.glAccountId,
                    debit: new Decimal(0),
                    credit: liabilityAmount,
                    description: 'Bank / cash payment for supplier advance',
                },
            ]
            await pushPreview(
                counterAccount.glAccountId,
                'SUPPLIER_ADVANCE',
                liabilityAmount,
                new Decimal(0),
                'Supplier advance / down payment',
            )
            await pushPreview(
                bank.glAccountId,
                'BANK_ACCOUNT',
                new Decimal(0),
                liabilityAmount,
                'Bank / cash payment for supplier advance',
            )
        } else if (input.documentType === 'OPENING_BALANCE') {
            counterAccount = await this.resolveSingleRuleLine({
                companyId: input.companyId,
                postingDate: input.postingDate,
                currencyCode: input.currencyCode,
                transactionKeyCode: 'AP_OPENING_BALANCE',
                transactionType: 'SUPPLIER_OPENING_BALANCE',
                side: 'DEBIT',
                supplierAccountGroup,
                purpose: 'historical AP opening balance offset',
            })
            offsetRoute = 'OTHER'
            journalLines = [
                {
                    glAccountId: counterAccount.glAccountId,
                    debit: liabilityAmount,
                    credit: new Decimal(0),
                    description: 'Historical AP opening balance offset',
                },
                {
                    glAccountId: reconciliation.glAccountId,
                    debit: new Decimal(0),
                    credit: liabilityAmount,
                    description: 'Historical supplier opening liability',
                },
            ]
            await pushPreview(
                counterAccount.glAccountId,
                'AP_OPENING_BALANCE',
                liabilityAmount,
                new Decimal(0),
                'Historical AP opening balance offset',
            )
            await pushPreview(
                reconciliation.glAccountId,
                'AP_RECONCILIATION',
                new Decimal(0),
                liabilityAmount,
                'Historical supplier opening liability',
            )
        } else {
            const keys = reasonDef!.transactionKeyCodes
            const offsetSide: 'DEBIT' | 'CREDIT' =
                reasonDef!.offsetRoute === 'GRIR' ? 'CREDIT' : 'DEBIT'
            counterAccount = await this.resolveAdjustmentOffsetAccount({
                companyId: input.companyId,
                postingDate: input.postingDate,
                currencyCode: input.currencyCode,
                supplierAccountGroup,
                transactionKeyCodes: keys,
                side: offsetSide,
                purpose: `supplier ${input.documentType.toLowerCase()} offset (${reasonDef!.code})`,
            })
            if (input.documentType === 'CREDIT_MEMO') {
                // Dr AP (gross) / Cr offset (net) [/ Cr input VAT]
                journalLines = [
                    {
                        glAccountId: reconciliation.glAccountId,
                        debit: liabilityAmount,
                        credit: new Decimal(0),
                        description:
                            memoOrigin === 'BUYER_DEBIT_MEMO'
                                ? 'Buyer debit memo — AP liability reduction'
                                : 'Supplier credit memo — AP liability reduction',
                    },
                    {
                        glAccountId: counterAccount.glAccountId,
                        debit: new Decimal(0),
                        credit: netAmount,
                        description:
                            reasonDef!.offsetRoute === 'GRIR'
                                ? 'Credit GR/IR for returned goods (inventory already reduced by MM return)'
                                : `Credit memo offset (${reasonDef!.code})`,
                    },
                ]
                await pushPreview(
                    reconciliation.glAccountId,
                    'AP_RECONCILIATION',
                    liabilityAmount,
                    new Decimal(0),
                    'AP liability reduction',
                )
                await pushPreview(
                    counterAccount.glAccountId,
                    keys[0],
                    new Decimal(0),
                    netAmount,
                    reasonDef!.offsetRoute === 'GRIR'
                        ? 'GR/IR credit (no inventory credit)'
                        : `Offset ${reasonDef!.code}`,
                )
                if (taxAmount.gt(0) && tax.glAccountId) {
                    journalLines.push({
                        glAccountId: tax.glAccountId,
                        debit: new Decimal(0),
                        credit: taxAmount,
                        description: 'Credit memo input tax reversal',
                    })
                    await pushPreview(
                        tax.glAccountId,
                        'INPUT_VAT',
                        new Decimal(0),
                        taxAmount,
                        'Input tax reversal',
                    )
                }
            } else {
                // Dr offset (net) [/ Dr input VAT] / Cr AP
                journalLines = [
                    {
                        glAccountId: counterAccount.glAccountId,
                        debit: netAmount,
                        credit: new Decimal(0),
                        description: `Supplier additional charge offset (${reasonDef!.code})`,
                    },
                    {
                        glAccountId: reconciliation.glAccountId,
                        debit: new Decimal(0),
                        credit: liabilityAmount,
                        description: 'Supplier debit adjustment — AP liability increase',
                    },
                ]
                await pushPreview(
                    counterAccount.glAccountId,
                    keys[0],
                    netAmount,
                    new Decimal(0),
                    `Expense / offset ${reasonDef!.code}`,
                )
                await pushPreview(
                    reconciliation.glAccountId,
                    'AP_RECONCILIATION',
                    new Decimal(0),
                    liabilityAmount,
                    'AP liability increase',
                )
                if (taxAmount.gt(0) && tax.glAccountId) {
                    journalLines.push({
                        glAccountId: tax.glAccountId,
                        debit: taxAmount,
                        credit: new Decimal(0),
                        description: 'Debit adjustment input tax',
                    })
                    await pushPreview(
                        tax.glAccountId,
                        'INPUT_VAT',
                        taxAmount,
                        new Decimal(0),
                        'Input tax',
                    )
                }
            }
        }

        const resolvedDueDate =
            input.dueDate ??
            (input.documentType === 'ADVANCE'
                ? null
                : this.addDays(
                      input.baselineDate,
                      companyAccount?.paymentTerms?.dueDays ??
                          supplier.paymentTerms?.dueDays ??
                          0,
                  ))

        return {
            supplier,
            companyAccount,
            reconciliation,
            openItemAccount,
            counterAccount,
            journalLines,
            previewLines,
            reasonDef,
            memoOrigin,
            offsetRoute,
            referencedDocumentId,
            supplierReturnId,
            eligible,
            netAmount,
            taxAmount,
            grossAmount,
            liabilityAmount,
            taxCodeId: tax.taxCodeId,
            currencyCode: input.currencyCode,
            postingDate: input.postingDate,
            resolvedDueDate,
        }
    }

    private async resolveAdjustmentOffsetAccount(input: {
        companyId: string
        postingDate: Date
        currencyCode: string
        supplierAccountGroup: string
        transactionKeyCodes: string[]
        side: 'DEBIT' | 'CREDIT'
        purpose: string
    }) {
        let lastError: unknown
        for (const key of input.transactionKeyCodes) {
            try {
                return await this.resolveSingleRuleLine({
                    companyId: input.companyId,
                    postingDate: input.postingDate,
                    currencyCode: input.currencyCode,
                    transactionKeyCode: key,
                    transactionType:
                        key === 'GR_IR' || key === 'GR_IR_ADJUSTMENT'
                            ? 'GR_IR_CLEARING'
                            : 'SUPPLIER_INVOICE',
                    side: input.side,
                    supplierAccountGroup: input.supplierAccountGroup,
                    purpose: `${input.purpose} via ${key}`,
                })
            } catch (error) {
                lastError = error
            }
        }
        if (lastError instanceof BadRequestException) throw lastError
        throw new BadRequestException(
            `Unable to resolve adjustment offset account for ${input.purpose}.`,
        )
    }

    private async assertAdjustmentEligibleAmount(input: {
        companyId: string
        supplierId: string
        referencedDocumentId: string
        currencyCode: string
        requestedAmount: Decimal
        overrideEligible: boolean
        overrideEligibleApprovedBy: string | null
        overrideEligibleReason: string | null
        actorUserId: string | null
    }) {
        const referenced = await this.prisma.ficoApDocument.findFirst({
            where: {
                id: input.referencedDocumentId,
                companyId: input.companyId,
                supplierId: input.supplierId,
                status: 'POSTED',
                documentType: {
                    in: [
                        'INVOICE',
                        'EXPENSE_INVOICE',
                        'NON_PO_INVOICE',
                        'DEBIT_ADJUSTMENT',
                        'OPENING_BALANCE',
                    ],
                },
            },
            include: { openItem: true },
        })
        if (!referenced) {
            throw new BadRequestException(
                'Referenced original AP document was not found for this supplier/company.',
            )
        }
        if (referenced.currencyCode !== input.currencyCode) {
            throw new BadRequestException(
                'Adjustment currency must match the referenced original document currency.',
            )
        }
        const prior = await this.prisma.ficoApDocument.aggregate({
            where: {
                companyId: input.companyId,
                referencedDocumentId: input.referencedDocumentId,
                documentType: 'CREDIT_MEMO',
                status: 'POSTED',
            },
            _sum: { liabilityAmount: true },
        })
        const priorAdjustments = money(prior._sum.liabilityAmount)
        const eligibleAmount = money(referenced.liabilityAmount).minus(priorAdjustments)
        const exceeds = input.requestedAmount.gt(eligibleAmount.plus(MONEY_TOLERANCE))
        if (exceeds) {
            if (!input.overrideEligible) {
                throw new BadRequestException(
                    `Adjustment amount ${input.requestedAmount.toFixed(4)} exceeds eligible residual ${eligibleAmount.toFixed(4)} on the referenced document. Provide a separately approved overrideEligible flag with approver and reason.`,
                )
            }
            if (
                !input.overrideEligibleApprovedBy?.trim() ||
                !input.overrideEligibleReason?.trim()
            ) {
                throw new BadRequestException(
                    'Eligible-amount override requires overrideEligibleApprovedBy and overrideEligibleReason.',
                )
            }
            if (
                input.actorUserId &&
                input.overrideEligibleApprovedBy.trim() === input.actorUserId
            ) {
                throw new BadRequestException(
                    'Eligible-amount override approver must differ from the posting user.',
                )
            }
        }
        return {
            required: true,
            eligibleAmount: eligibleAmount.toFixed(4),
            priorAdjustments: priorAdjustments.toFixed(4),
            exceeds,
            overrideApplied: exceeds && input.overrideEligible,
        }
    }

    /** Shared posting path for AP-originated subledger documents. */
    private async postStandaloneApDocument(input: {
        companyId: string
        supplierId: string
        branchId?: string | null
        documentType: 'CREDIT_MEMO' | 'DEBIT_ADJUSTMENT' | 'ADVANCE' | 'OPENING_BALANCE'
        documentDate: Date
        postingDate: Date
        baselineDate: Date
        dueDate: Date | null
        currencyCode: string
        amount: Decimal
        taxAmount?: Decimal
        taxCodeId?: string | null
        referenceNumber: string | null
        reasonCode?: string | null
        memoOrigin?: string | null
        reason: string | null
        referencedDocumentId?: string | null
        supplierReturnId?: string | null
        overrideEligible?: boolean
        overrideEligibleApprovedBy?: string | null
        overrideEligibleReason?: string | null
        paymentBlocked: boolean
        idempotencyKey: string
        paymentMethodCode?: string | null
        bankAccountId?: string | null
        historicalBackpostingRunId?: string
        allowBlockedSupplier?: boolean
        user: Actor
    }) {
        const plan = await this.composeApAdjustmentPlan(input)
        const journalDocumentType = {
            CREDIT_MEMO: 'AP_CREDIT_MEMO',
            DEBIT_ADJUSTMENT: 'AP_DEBIT_ADJUSTMENT',
            ADVANCE: 'AP_ADVANCE',
            OPENING_BALANCE: 'AP_OPENING_BALANCE',
        }[input.documentType]
        const openItemDirection =
            input.documentType === 'CREDIT_MEMO' || input.documentType === 'ADVANCE'
                ? 'DEBIT'
                : 'CREDIT'
        let documentId: string | null = null
        const journal = await this.journal.postAutomaticJournal({
            companyId: input.companyId,
            documentType: journalDocumentType,
            documentDate: input.documentDate,
            postingDate: input.postingDate,
            currencyCode: input.currencyCode,
            sourceModule: 'AP',
            sourceDocumentType:
                input.documentType === 'OPENING_BALANCE'
                    ? 'AP_HISTORICAL_MIGRATION'
                    : `AP_${input.documentType}`,
            sourceDocumentId: input.historicalBackpostingRunId ?? input.idempotencyKey,
            supplierId: input.supplierId,
            idempotencyKey: input.idempotencyKey,
            sourcePostingKey: input.idempotencyKey,
            description: `Supplier ${input.documentType.replaceAll('_', ' ').toLowerCase()}${input.referenceNumber ? ` ${input.referenceNumber}` : ''}${plan.reasonDef ? ` (${plan.reasonDef.code})` : ''}`,
            reference: input.referenceNumber,
            lines: plan.journalLines,
            metadata: {
                apDocumentType: input.documentType,
                historicalBackpostingRunId: input.historicalBackpostingRunId ?? null,
                reconciliationAccountId: plan.openItemAccount.glAccountId,
                reconciliationAccountCode: plan.openItemAccount.accountCode,
                counterAccountId: plan.counterAccount.glAccountId,
                reasonCode: plan.reasonDef?.code ?? null,
                memoOrigin: plan.memoOrigin,
                offsetRoute: plan.offsetRoute,
                referencedDocumentId: plan.referencedDocumentId,
                supplierReturnId: plan.supplierReturnId,
                reason: input.reason,
            },
            postImmediately: true,
            postingSource: 'AUTOMATIC',
            actorUserId: input.user?.id ?? null,
            subledgerPosting: 'AP',
            afterPersist: async (tx, journalEntry) => {
                const document = await tx.ficoApDocument.create({
                    data: {
                        companyId: input.companyId,
                        supplierId: input.supplierId,
                        supplierCompanyAccountId: plan.companyAccount?.id ?? null,
                        journalEntryId: journalEntry.id,
                        historicalBackpostingRunId:
                            input.historicalBackpostingRunId ?? null,
                        documentType: input.documentType,
                        status: 'POSTED',
                        referenceNumber: input.referenceNumber,
                        reasonCode: plan.reasonDef?.code ?? null,
                        memoOrigin: plan.memoOrigin,
                        offsetRoute: plan.offsetRoute,
                        offsetAccountId: plan.counterAccount.glAccountId,
                        offsetAccountCode: plan.counterAccount.accountCode,
                        referencedDocumentId: plan.referencedDocumentId,
                        supplierReturnId: plan.supplierReturnId,
                        overrideEligibleApprovedBy: plan.eligible.overrideApplied
                            ? (input.overrideEligibleApprovedBy ?? null)
                            : null,
                        overrideEligibleApprovedAt: plan.eligible.overrideApplied
                            ? new Date()
                            : null,
                        overrideEligibleReason: plan.eligible.overrideApplied
                            ? (input.overrideEligibleReason ?? null)
                            : null,
                        documentDate: input.documentDate,
                        postingDate: input.postingDate,
                        baselineDate: input.baselineDate,
                        dueDate: plan.resolvedDueDate,
                        currencyCode: input.currencyCode,
                        netAmount: plan.netAmount,
                        taxAmount: plan.taxAmount,
                        withholdingAmount: new Decimal(0),
                        grossAmount: plan.grossAmount,
                        liabilityAmount: plan.liabilityAmount,
                        reconciliationAccountId: plan.openItemAccount.glAccountId,
                        reconciliationAccountCode: plan.openItemAccount.accountCode,
                        taxCodeId: plan.taxCodeId,
                        paymentBlocked: input.paymentBlocked,
                        createdBy: input.user?.id ?? null,
                    },
                })
                documentId = document.id
                await tx.ficoApOpenItem.create({
                    data: {
                        companyId: input.companyId,
                        branchId: input.branchId ?? null,
                        supplierId: input.supplierId,
                        documentId: document.id,
                        reconciliationAccountId: plan.openItemAccount.glAccountId,
                        itemType: input.documentType,
                        direction: openItemDirection,
                        originalAmount: plan.liabilityAmount,
                        openAmount: plan.liabilityAmount,
                        currencyCode: input.currencyCode,
                        baselineDate: input.baselineDate,
                        dueDate: plan.resolvedDueDate,
                        paymentBlocked: input.paymentBlocked,
                        status: 'OPEN',
                    },
                })
                await tx.ficoAccountingAuditLog.create({
                    data: {
                        companyId: input.companyId,
                        actorId: input.user?.id ?? null,
                        action: `AP_${input.documentType}_POST`,
                        entityType: 'FicoApDocument',
                        entityId: document.id,
                        newValues: {
                            journalEntryId: journalEntry.id,
                            supplierId: input.supplierId,
                            amount: plan.liabilityAmount.toString(),
                            reasonCode: plan.reasonDef?.code ?? null,
                            memoOrigin: plan.memoOrigin,
                            offsetRoute: plan.offsetRoute,
                            offsetAccountId: plan.counterAccount.glAccountId,
                            referencedDocumentId: plan.referencedDocumentId,
                            supplierReturnId: plan.supplierReturnId,
                            clearingAccountId: plan.openItemAccount.glAccountId,
                        },
                        reason: input.reason,
                    },
                })
            },
        })
        if (journal.duplicate) {
            const duplicate = await this.prisma.ficoApDocument.findFirst({
                where: { journalEntryId: journal.journalEntryId },
                select: { id: true, journalEntryId: true, documentType: true },
            })
            if (duplicate) return { ...duplicate, duplicate: true, created: false }
        }
        return {
            id: documentId,
            journalEntryId: journal.journalEntryId,
            documentNumber: journal.documentNumber,
            duplicate: journal.duplicate,
            created: journal.created,
            reasonCode: plan.reasonDef?.code ?? null,
            memoOrigin: plan.memoOrigin,
            offsetRoute: plan.offsetRoute,
        }
    }

    private adjustmentIdempotencyKey(dto: CreateFicoApAdjustmentDto) {
        if (dto.idempotencyKey?.trim()) {
            return `AP_${dto.documentType}:${dto.companyId}:${dto.idempotencyKey.trim()}`
        }
        return [
            `AP_${dto.documentType}`,
            dto.companyId,
            dto.supplierId,
            dto.postingDate,
            dto.referenceNumber?.trim() || '-',
            money(dto.amount).toString(),
        ].join(':')
    }

    private clearingIdempotencyKey(
        dto: CreateFicoApClearingDto,
        allocations: Array<{
            debitOpenItemId: string
            creditOpenItemId: string
            amount: Decimal
        }>,
    ) {
        if (dto.idempotencyKey?.trim()) {
            return `AP_CLEARING:${dto.companyId}:${dto.idempotencyKey.trim()}`
        }
        const signature = allocations
            .map(
                (allocation) =>
                    `${allocation.debitOpenItemId}:${allocation.creditOpenItemId}:${allocation.amount.toString()}`,
            )
            .sort()
            .join('|')
        return [
            'AP_CLEARING',
            dto.companyId,
            dto.supplierId,
            dto.clearingDate,
            dto.reference?.trim() || '-',
            signature,
        ].join(':')
    }

    private assertSupplierTransactionCurrency(
        companyAccount: { transactionCurrencyCode: string | null } | null,
        currencyCode: string,
    ) {
        const configured = companyAccount?.transactionCurrencyCode?.trim().toUpperCase()
        if (configured && configured !== currencyCode.trim().toUpperCase()) {
            throw new BadRequestException(
                `Supplier accounting is restricted to transaction currency ${configured}.`,
            )
        }
    }

    /**
     * Phase 01 columns are additive but the migration is deployed separately.
     * Detect them once so the service keeps working on a pre-migration database;
     * new fields/hardening activate only after the migration is applied.
     */
    private apFinancialFieldsReady: boolean | null = null

    private async hasApFinancialFields(): Promise<boolean> {
        if (this.apFinancialFieldsReady !== null) return this.apFinancialFieldsReady
        try {
            const rows = await this.prisma.$queryRawUnsafe<Array<{ ok: boolean }>>(
                `SELECT EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_name = 'fico_supplier_bank_approvals'
                      AND column_name = 'verificationStatus'
                ) AS ok`,
            )
            this.apFinancialFieldsReady = Boolean(rows?.[0]?.ok)
        } catch {
            this.apFinancialFieldsReady = false
        }
        return this.apFinancialFieldsReady
    }

    /** Explicit select avoids asking Prisma for columns that do not exist yet. */
    private supplierCompanyAccountSelect(enriched: boolean) {
        return {
            id: true,
            supplierId: true,
            companyId: true,
            supplierAccountGroup: true,
            reconciliationAccountId: true,
            paymentTermsId: true,
            defaultPaymentMethodCode: true,
            transactionCurrencyCode: true,
            defaultPurchaseTaxCodeId: true,
            withholdingTaxCodeId: true,
            taxIdentificationNumber: true,
            taxClassification: true,
            invoiceToleranceAmount: true,
            invoiceTolerancePercent: true,
            ...(enriched
                ? {
                      invoiceToleranceGroup: true,
                      vatApplicable: true,
                      financialClassification: true,
                  }
                : {}),
            postingBlocked: true,
            paymentBlocked: true,
            alternativePayeeSupplierId: true,
            alternativePayeeAuthorized: true,
            alternativePayeeAuthorizedBy: true,
            alternativePayeeAuthorizedAt: true,
            status: true,
            createdBy: true,
            updatedBy: true,
            createdAt: true,
            updatedAt: true,
            reconciliationAccount: {
                select: { id: true, accountCode: true, accountName: true },
            },
            paymentTerms: true,
            defaultPurchaseTaxCode: { select: { id: true, code: true, name: true } },
            withholdingTaxCode: { select: { id: true, code: true, name: true } },
            alternativePayeeSupplier: {
                select: { id: true, supplierCode: true, supplierName: true },
            },
            bankApprovals: {
                select: {
                    id: true,
                    supplierCompanyAccountId: true,
                    supplierBankAccountId: true,
                    companyId: true,
                    status: true,
                    isDefault: true,
                    approvedBy: true,
                    approvedAt: true,
                    remarks: true,
                    createdAt: true,
                    updatedAt: true,
                    ...(enriched
                        ? {
                              verificationStatus: true,
                              verifiedBy: true,
                              verifiedAt: true,
                              effectiveFrom: true,
                          }
                        : {}),
                    supplierBankAccount: true,
                },
                orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
            },
        } satisfies Prisma.FicoSupplierCompanyAccountSelect
    }

    private async resolveInvoiceCurrency(input: {
        invoice: { currency: { code: string } | null }
        payload: MmAccountingDispatchPayload
    }) {
        const raw = input.invoice.currency?.code ?? input.payload.currencyCode
        if (raw?.trim()) return raw.trim().toUpperCase()
        const settings = await this.prisma.ficoCompanyAccountingSettings.findUnique({
            where: { companyId: input.payload.companyId },
            select: { baseCurrency: true },
        })
        if (!settings?.baseCurrency) {
            throw new BadRequestException('Supplier invoice currency is missing.')
        }
        return settings.baseCurrency.toUpperCase()
    }

    /**
     * Server-side accounting plan for a direct / expense supplier invoice.
     * Used by both preview and posting — the frontend never supplies G/L ids.
     */
    private async composeDirectInvoiceAccounting(input: {
        dto: CreateFicoApDirectInvoiceDto
        supplier: { paymentTerms?: ApTermsLike | null }
        companyAccount: {
            id?: string
            paymentTerms?: ApTermsLike | null
        } | null
        supplierAccountGroup: string
        reconciliation: { glAccountId: string; accountCode: string }
        tax: {
            taxCodeId: string | null
            taxAmount: Decimal
            glAccountId: string | null
            isRecoverable: boolean
        }
        withholding: {
            taxCodeId: string | null
            taxAmount: Decimal
            glAccountId: string | null
        }
        netAmount: Decimal
        taxAmount: Decimal
        withholdingAmount: Decimal
        liabilityAmount: Decimal
        postingDate: Date
        baselineDate: Date
        currencyCode: string
    }) {
        const expenseAccount = await this.resolveSingleRuleLine({
            companyId: input.dto.companyId,
            postingDate: input.postingDate,
            currencyCode: input.currencyCode,
            transactionKeyCode: 'PURCHASE_EXPENSE',
            transactionType: 'SUPPLIER_INVOICE',
            side: 'DEBIT',
            supplierAccountGroup: input.supplierAccountGroup,
            purpose:
                input.dto.invoiceKind === 'EXPENSE_INVOICE'
                    ? 'expense supplier invoice offset (PURCHASE_EXPENSE)'
                    : 'non-PO supplier invoice offset (PURCHASE_EXPENSE)',
            documentReference: input.dto.supplierInvoiceNumber,
        })

        const previewLines: Array<{
            transactionKey: string
            glAccountId: string
            accountCode: string
            accountName: string
            debit: string
            credit: string
            currencyCode: string
            description: string
            mappingSource: string
            validationResult: 'OK'
        }> = []

        const enrich = async (
            glAccountId: string,
            transactionKey: string,
            debit: Decimal,
            credit: Decimal,
            description: string,
            mappingSource: string,
        ) => {
            const account = await this.prisma.ficoGlAccount.findUnique({
                where: { id: glAccountId },
                select: { id: true, accountCode: true, accountName: true },
            })
            if (!account) {
                throw new BadRequestException(
                    `Unable to post supplier invoice ${input.dto.supplierInvoiceNumber}. Resolved G/L account is missing for ${transactionKey}.`,
                )
            }
            previewLines.push({
                transactionKey,
                glAccountId: account.id,
                accountCode: account.accountCode,
                accountName: account.accountName,
                debit: debit.toFixed(4),
                credit: credit.toFixed(4),
                currencyCode: input.currencyCode,
                description,
                mappingSource,
                validationResult: 'OK',
            })
            return {
                glAccountId: account.id,
                debit,
                credit,
                description,
            }
        }

        const lines = [
            await enrich(
                expenseAccount.glAccountId,
                'PURCHASE_EXPENSE',
                input.netAmount,
                new Decimal(0),
                input.dto.invoiceKind === 'EXPENSE_INVOICE'
                    ? 'Expense supplier invoice'
                    : 'Non-PO supplier invoice',
                expenseAccount.mappingSource ?? 'CENTRAL_RULE',
            ),
        ]
        if (input.taxAmount.gt(0)) {
            if (!input.tax.glAccountId) {
                throw new BadRequestException(
                    `Unable to post supplier invoice ${input.dto.supplierInvoiceNumber}. The configured purchase tax code has no posting G/L account for ${input.tax.isRecoverable ? 'INPUT_VAT' : 'NONRECOVERABLE_TAX'}.`,
                )
            }
            lines.push(
                await enrich(
                    input.tax.glAccountId,
                    input.tax.isRecoverable ? 'INPUT_VAT' : 'NONRECOVERABLE_TAX',
                    input.taxAmount,
                    new Decimal(0),
                    input.tax.isRecoverable
                        ? 'Recoverable input tax'
                        : 'Non-recoverable purchase tax',
                    'TAX_CODE_MASTER',
                ),
            )
        }
        lines.push(
            await enrich(
                input.reconciliation.glAccountId,
                'AP_RECON',
                new Decimal(0),
                input.liabilityAmount,
                'Supplier reconciliation liability',
                'SUPPLIER_MASTER_OR_RULE',
            ),
        )
        if (input.withholdingAmount.gt(0)) {
            if (!input.withholding.glAccountId) {
                throw new BadRequestException(
                    `Unable to post supplier invoice ${input.dto.supplierInvoiceNumber}. The configured withholding tax code has no payable G/L account (WITHHOLDING_TAX).`,
                )
            }
            lines.push(
                await enrich(
                    input.withholding.glAccountId,
                    'WITHHOLDING_TAX',
                    new Decimal(0),
                    input.withholdingAmount,
                    'Withholding tax payable',
                    'TAX_CODE_MASTER',
                ),
            )
        }

        const appliedTerms =
            input.companyAccount?.paymentTerms ?? input.supplier.paymentTerms
        const resolvedDueDate = this.resolveDueDate({
            terms: appliedTerms,
            baselineDate: input.baselineDate,
            postingDate: input.postingDate,
            explicitDueDate: input.dto.dueDate ? day(input.dto.dueDate) : null,
        })

        return {
            lines,
            previewLines,
            appliedTerms,
            resolvedDueDate,
        }
    }

    /**
     * Dry-run accounting preview for a direct / expense supplier invoice.
     * Resolves accounts on the server; never trusts frontend G/L assignments.
     */
    async previewDirectSupplierInvoice(
        dto: CreateFicoApDirectInvoiceDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const postingDate = day(dto.postingDate)
        const baselineDate = day(dto.baselineDate ?? dto.documentDate)
        const currencyCode = dto.currencyCode.trim().toUpperCase()

        const supplier = await this.prisma.mmSupplier.findFirst({
            where: { id: dto.supplierId, deletedAt: null },
            include: { paymentTerms: true },
        })
        if (!supplier) throw new NotFoundException('Supplier not found.')

        const companyAccount = await this.prisma.ficoSupplierCompanyAccount.findUnique({
            where: {
                supplierId_companyId: {
                    supplierId: dto.supplierId,
                    companyId: dto.companyId,
                },
            },
            include: { paymentTerms: true },
        })
        if (companyAccount?.status !== undefined && companyAccount.status !== 'ACTIVE') {
            throw new BadRequestException(
                'Supplier accounting master is inactive for this company.',
            )
        }
        if (companyAccount?.postingBlocked) {
            throw new BadRequestException(
                'Supplier accounting master has a posting block for this company.',
            )
        }
        this.assertSupplierTransactionCurrency(companyAccount, currencyCode)

        const supplierAccountGroup =
            companyAccount?.supplierAccountGroup?.trim() || 'STANDARD'
        const reconciliation = await this.resolveReconciliationAccount({
            companyId: dto.companyId,
            currencyCode,
            postingDate,
            supplierAccountGroup,
            configuredAccountId: companyAccount?.reconciliationAccountId ?? null,
        })
        const grossAmount = money(dto.grossAmount)
        const taxCodeId = dto.taxCodeId ?? companyAccount?.defaultPurchaseTaxCodeId ?? null
        const tax = await this.resolvePurchaseTax({
            taxCodeId,
            companyId: dto.companyId,
            postingDate,
            currencyCode,
            grossAmount,
            sourceTaxAmount: money(dto.taxAmount ?? 0),
        })
        const withholdingTaxCodeId =
            dto.withholdingTaxCodeId ?? companyAccount?.withholdingTaxCodeId ?? null
        const withholding = await this.resolveWithholdingTax({
            taxCodeId: withholdingTaxCodeId,
            companyId: dto.companyId,
            postingDate,
            currencyCode,
            taxableAmount: grossAmount,
        })
        const netAmount = tax.netAmount
        const taxAmount = tax.taxAmount
        const withholdingAmount = withholding.taxAmount
        const liabilityAmount = grossAmount.minus(withholdingAmount)
        if (!liabilityAmount.gt(0)) {
            throw new BadRequestException(
                'Withholding tax cannot fully consume a supplier invoice liability.',
            )
        }

        const plan = await this.composeDirectInvoiceAccounting({
            dto,
            supplier,
            companyAccount,
            supplierAccountGroup,
            reconciliation,
            tax,
            withholding,
            netAmount,
            taxAmount,
            withholdingAmount,
            liabilityAmount,
            postingDate,
            baselineDate,
            currencyCode,
        })

        return {
            preview: true,
            posted: false,
            companyId: dto.companyId,
            supplierId: dto.supplierId,
            supplierInvoiceNumber: dto.supplierInvoiceNumber.trim(),
            currencyCode,
            documentDate: day(dto.documentDate).toISOString().slice(0, 10),
            postingDate: postingDate.toISOString().slice(0, 10),
            dueDate: plan.resolvedDueDate.dueDate.toISOString().slice(0, 10),
            baselineMethod: plan.resolvedDueDate.baselineMethod,
            amounts: {
                netAmount: netAmount.toFixed(4),
                taxAmount: taxAmount.toFixed(4),
                withholdingAmount: withholdingAmount.toFixed(4),
                grossAmount: grossAmount.toFixed(4),
                liabilityAmount: liabilityAmount.toFixed(4),
            },
            lines: plan.previewLines,
            validationResult: 'OK' as const,
            note: 'Preview only. Final posting re-resolves and validates accounts on the server.',
        }
    }

    private async resolveReconciliationAccount(input: {
        companyId: string
        currencyCode: string
        postingDate: Date
        supplierAccountGroup: string
        configuredAccountId: string | null
    }) {
        if (input.configuredAccountId) {
            return this.assertSupplierReconciliationAccount({
                companyId: input.companyId,
                glAccountId: input.configuredAccountId,
                postingDate: input.postingDate,
                currencyCode: input.currencyCode,
            })
        }
        try {
            const line = await this.resolveSingleRuleLine({
                companyId: input.companyId,
                postingDate: input.postingDate,
                currencyCode: input.currencyCode,
                transactionKeyCode: 'SUPPLIER_RECON',
                transactionType: 'SUPPLIER_INVOICE',
                side: 'CREDIT',
                supplierAccountGroup: input.supplierAccountGroup,
                purpose: 'supplier reconciliation account',
            })
            return this.assertSupplierReconciliationAccount({
                companyId: input.companyId,
                glAccountId: line.glAccountId,
                postingDate: input.postingDate,
                currencyCode: input.currencyCode,
            })
        } catch (error) {
            if (!isNoRuleError(error)) throw error
        }
        const settings = await this.prisma.ficoCompanyAccountingSettings.findUnique({
            where: { companyId: input.companyId },
            select: { defaultPayableAccountId: true },
        })
        if (!settings?.defaultPayableAccountId) {
            throw new BadRequestException(
                'Unable to post supplier invoice. No active supplier reconciliation account mapping exists for the selected supplier and company. Maintain the supplier accounting master, an ACTIVE SUPPLIER_RECON / AP_RECON determination rule, or an approved company default payable account, then retry.',
            )
        }
        return this.assertSupplierReconciliationAccount({
            companyId: input.companyId,
            glAccountId: settings.defaultPayableAccountId,
            postingDate: input.postingDate,
            currencyCode: input.currencyCode,
        })
    }

    private async assertSupplierReconciliationAccount(input: {
        companyId: string
        glAccountId: string
        postingDate: Date
        currencyCode?: string
    }) {
        await this.postingValidation.assertAccountPostable(
            input.companyId,
            input.glAccountId,
            'AUTOMATIC',
            input.currencyCode?.toUpperCase() ?? 'PHP',
            undefined,
            input.postingDate,
        )
        const account = await this.prisma.ficoGlAccount.findUnique({
            where: { id: input.glAccountId },
            select: {
                id: true,
                accountCode: true,
                accountName: true,
                accountType: true,
                isReconciliationAccount: true,
                reconciliationType: true,
            },
        })
        if (!account) throw new NotFoundException('Supplier reconciliation G/L account not found.')
        if (
            account.accountType !== 'LIABILITY' ||
            !account.isReconciliationAccount ||
            account.reconciliationType !== 'AP'
        ) {
            throw new BadRequestException(
                `G/L account ${account.accountCode} must be an active AP reconciliation liability account.`,
            )
        }
        return { glAccountId: account.id, accountCode: account.accountCode }
    }

    private async resolveSingleRuleLine(input: {
        companyId: string
        postingDate: Date
        currencyCode: string
        transactionKeyCode: string
        transactionType: string
        side: 'DEBIT' | 'CREDIT'
        supplierAccountGroup: string
        paymentMethodCode?: string | null
        bankAccountId?: string | null
        purpose: string
        documentReference?: string | null
    }) {
        let result
        try {
            result = await this.accountResolution.resolve({
                companyId: input.companyId,
                sourceModule: 'AP',
                transactionType: input.transactionType,
                transactionKeyCode: input.transactionKeyCode,
                postingDate: input.postingDate,
                currencyCode: input.currencyCode,
                supplierAccountGroup: input.supplierAccountGroup,
                paymentMethodCode: input.paymentMethodCode ?? null,
                bankAccountId: input.bankAccountId ?? null,
            })
        } catch (error) {
            if (isNoRuleError(error)) {
                const doc = input.documentReference
                    ? ` supplier invoice ${input.documentReference}`
                    : ''
                throw new BadRequestException(
                    `Unable to post${doc}. No active ${input.transactionKeyCode} account mapping exists for the selected supplier and company. Correct account determination and retry.`,
                )
            }
            throw error
        }
        const candidates =
            input.side === 'DEBIT' ? result.debitLines : result.creditLines
        if (candidates.length !== 1) {
            throw new BadRequestException(
                `Account determination for ${input.purpose} must resolve exactly one ${input.side.toLowerCase()} G/L line.`,
            )
        }
        return {
            ...candidates[0],
            mappingSource: result.rule
                ? `CENTRAL_RULE:${result.rule.determinationCode}`
                : 'CENTRAL_RULE',
        }
    }

    private async resolvePurchaseTax(input: {
        taxCodeId: string | null
        companyId: string
        postingDate: Date
        currencyCode: string
        grossAmount: Decimal
        sourceTaxAmount: Decimal
    }) {
        if (!input.taxCodeId) {
            if (input.sourceTaxAmount.gt(0)) {
                throw new BadRequestException(
                    'Supplier invoice tax requires an active FICO purchase tax code; tax rates are never hardcoded.',
                )
            }
            return {
                taxCodeId: null as string | null,
                taxAmount: new Decimal(0),
                netAmount: input.grossAmount,
                glAccountId: null as string | null,
                isRecoverable: true,
            }
        }
        const taxCode = await this.loadEffectiveTaxCode({
            taxCodeId: input.taxCodeId,
            companyId: input.companyId,
            postingDate: input.postingDate,
            type: 'purchase',
        })
        const sourceNet = input.grossAmount.minus(input.sourceTaxAmount)
        if (sourceNet.lt(0)) {
            throw new BadRequestException('Supplier invoice tax amount exceeds the document total.')
        }
        const calculation = this.taxCalculation.calculate({
            taxCodeId: taxCode.id,
            taxCode: taxCode.code,
            companyId: input.companyId,
            taxType: taxCode.taxType,
            calculationMethod: taxCode.calculationMethod,
            roundingMethod: taxCode.roundingMethod,
            roundingLevel: taxCode.roundingLevel,
            decimalPrecision: taxCode.decimalPrecision,
            isRecoverable: taxCode.isRecoverable,
            rate: taxCode.taxRates[0]
                ? {
                      rate: taxCode.taxRates[0].rate,
                      rateUnit: taxCode.taxRates[0].rateUnit,
                  }
                : null,
            amount:
                taxCode.calculationMethod === 'TAX_INCLUSIVE'
                    ? input.grossAmount
                    : sourceNet,
            transactionDate: input.postingDate.toISOString().slice(0, 10),
            transactionType: 'SUPPLIER_INVOICE',
        })
        const taxAmount = money(calculation.taxAmount)
        if (taxAmount.minus(input.sourceTaxAmount).abs().gt(MONEY_TOLERANCE)) {
            throw new BadRequestException(
                `Supplier invoice tax does not match active tax code ${taxCode.code}. Correct the invoice or the effective FICO tax configuration.`,
            )
        }
        const glAccountId = taxCode.isRecoverable
            ? taxCode.inputTaxGlAccountId
            : taxCode.nonRecoverableTaxGlAccountId
        if (taxAmount.gt(0) && !glAccountId) {
            throw new BadRequestException(
                `Active tax code ${taxCode.code} is missing its ${taxCode.isRecoverable ? 'input tax' : 'non-recoverable tax'} G/L account.`,
            )
        }
        if (glAccountId) {
            await this.postingValidation.assertAccountPostable(
                input.companyId,
                glAccountId,
                'AUTOMATIC',
                input.currencyCode,
                undefined,
                input.postingDate,
            )
        }
        return {
            taxCodeId: taxCode.id,
            taxAmount,
            netAmount: money(calculation.netAmount),
            glAccountId,
            isRecoverable: taxCode.isRecoverable,
        }
    }

    private async resolveWithholdingTax(input: {
        taxCodeId: string | null
        companyId: string
        postingDate: Date
        currencyCode: string
        taxableAmount: Decimal
    }) {
        if (!input.taxCodeId) {
            return { taxCodeId: null as string | null, taxAmount: new Decimal(0), glAccountId: null as string | null }
        }
        const taxCode = await this.loadEffectiveTaxCode({
            taxCodeId: input.taxCodeId,
            companyId: input.companyId,
            postingDate: input.postingDate,
            type: 'withholding',
        })
        const calculation = this.taxCalculation.calculate({
            taxCodeId: taxCode.id,
            taxCode: taxCode.code,
            companyId: input.companyId,
            taxType: taxCode.taxType,
            calculationMethod: taxCode.calculationMethod,
            roundingMethod: taxCode.roundingMethod,
            roundingLevel: taxCode.roundingLevel,
            decimalPrecision: taxCode.decimalPrecision,
            isRecoverable: false,
            rate: taxCode.taxRates[0]
                ? { rate: taxCode.taxRates[0].rate, rateUnit: taxCode.taxRates[0].rateUnit }
                : null,
            amount: input.taxableAmount,
            transactionDate: input.postingDate.toISOString().slice(0, 10),
            transactionType: 'SUPPLIER_INVOICE',
        })
        const taxAmount = money(calculation.taxAmount)
        if (taxAmount.gt(0) && !taxCode.withholdingPayableGlAccountId) {
            throw new BadRequestException(
                `Active withholding tax code ${taxCode.code} is missing a withholding payable G/L account.`,
            )
        }
        if (taxCode.withholdingPayableGlAccountId) {
            await this.postingValidation.assertAccountPostable(
                input.companyId,
                taxCode.withholdingPayableGlAccountId,
                'AUTOMATIC',
                input.currencyCode,
                undefined,
                input.postingDate,
            )
        }
        return {
            taxCodeId: taxCode.id,
            taxAmount,
            glAccountId: taxCode.withholdingPayableGlAccountId,
        }
    }

    private async loadEffectiveTaxCode(input: {
        taxCodeId: string
        companyId: string
        postingDate: Date
        type: 'purchase' | 'withholding'
    }) {
        const taxCode = await this.prisma.ficoTaxCode.findFirst({
            where: {
                id: input.taxCodeId,
                status: 'ACTIVE',
                OR: [{ companyId: input.companyId }, { companyId: null }],
                ...(input.type === 'purchase'
                    ? { isPurchaseApplicable: true }
                    : { taxType: 'WITHHOLDING_TAX' }),
            },
            include: {
                taxRates: {
                    where: {
                        companyId: input.companyId,
                        status: 'ACTIVE',
                        effectiveFrom: { lte: input.postingDate },
                        OR: [
                            { effectiveTo: null },
                            { effectiveTo: { gte: input.postingDate } },
                        ],
                    },
                    orderBy: { effectiveFrom: 'desc' },
                    take: 1,
                },
            },
        })
        if (!taxCode) {
            throw new BadRequestException(
                `No active ${input.type} tax code is effective for this company and posting date.`,
            )
        }
        if (!taxCode.taxRates.length && taxCode.calculationMethod !== 'NOT_APPLICABLE') {
            throw new BadRequestException(
                `Tax code ${taxCode.code} has no active effective tax rate.`,
            )
        }
        return taxCode
    }

    private resolveMatchedInvoiceDimensions(invoice: {
        branchId?: string | null
        lines?: Array<{
            id: string
            materialId?: string | null
            costCenterCode?: string | null
            profitCenterCode?: string | null
            purchaseOrderLine?: {
                id?: string
                costCenterId?: string | null
                projectId?: string | null
            } | null
        }>
    }) {
        const first = invoice.lines?.[0]
        return {
            branchId: invoice.branchId ?? null,
            costCenterId: first?.purchaseOrderLine?.costCenterId ?? null,
            profitCenterId: null as string | null,
            materialId: first?.materialId ?? null,
            sourceDocumentLineId: first?.id ?? null,
        }
    }

    private buildGrIrAllocations(lines: Array<any>) {
        const allocations: Array<{
            invoiceLineId: string
            goodsReceiptLineId: string
            allocatedQuantity: Decimal
            allocatedAmount: Decimal
        }> = []
        for (const line of lines) {
            const quantity = money(line.invoicedQuantity)
            const lineNet = money(line.lineTotal).minus(money(line.taxAmount))
            for (const receipt of line.receipts ?? []) {
                const receiptQuantity = money(receipt.allocatedQuantity)
                const hasGrUnitCost =
                    receipt.goodsReceiptLine &&
                    receipt.goodsReceiptLine.unitCost !== null &&
                    receipt.goodsReceiptLine.unitCost !== undefined
                const amount = hasGrUnitCost
                    ? money(receipt.goodsReceiptLine.unitCost).mul(receiptQuantity)
                    : quantity.gt(0)
                      ? lineNet.mul(receiptQuantity).div(quantity)
                      : new Decimal(0)
                allocations.push({
                    invoiceLineId: line.id,
                    goodsReceiptLineId: receipt.goodsReceiptLineId,
                    allocatedQuantity: receiptQuantity,
                    allocatedAmount: amount.toDecimalPlaces(4),
                })
            }
        }
        return allocations
    }

    /**
     * Phase 09 — authoritative remaining open amount from allocation history.
     * Reversed allocations are excluded. The persisted `openAmount` cache must
     * equal this value after every pay / clear / reverse mutation.
     */
    private async deriveOpenAmountFromAllocations(
        tx: Prisma.TransactionClient,
        openItemId: string,
        originalAmount: Decimal | Prisma.Decimal | number | string,
    ): Promise<Decimal> {
        const [payments, debitClearings, creditClearings, residualOut] =
            await Promise.all([
                tx.ficoApPaymentAllocation.aggregate({
                    where: { openItemId, status: 'CLEARED' },
                    _sum: { amount: true },
                }),
                tx.ficoApClearingAllocation.aggregate({
                    where: { debitOpenItemId: openItemId, status: 'CLEARED' },
                    _sum: { amount: true },
                }),
                tx.ficoApClearingAllocation.aggregate({
                    where: { creditOpenItemId: openItemId, status: 'CLEARED' },
                    _sum: { amount: true },
                }),
                tx.ficoApResidualTransfer.aggregate({
                    where: { fromOpenItemId: openItemId, status: 'CLEARED' },
                    _sum: { amount: true },
                }),
            ])
        return apDeriveOpenAmount({
            originalAmount,
            allocatedPayments: money(payments._sum.amount),
            allocatedClearings: money(debitClearings._sum.amount).plus(
                money(creditClearings._sum.amount),
            ),
            residualTransferredOut: money(residualOut._sum.amount),
        })
    }

    private async syncOpenItemBalanceFromAllocations(
        tx: Prisma.TransactionClient,
        input: {
            openItemId: string
            originalAmount: Decimal | Prisma.Decimal | number | string
            clearingDate?: Date | null
            reversed?: boolean
        },
    ) {
        const original = money(input.originalAmount)
        const nextAmount = await this.deriveOpenAmountFromAllocations(
            tx,
            input.openItemId,
            original,
        )
        if (nextAmount.lt(-MONEY_TOLERANCE)) {
            throw new BadRequestException(
                'AP open-item allocations exceed the original payable amount.',
            )
        }
        const safeAmount = nextAmount.lt(0) ? new Decimal(0) : nextAmount
        const status = apOpenItemStatusFromBalance(
            original,
            safeAmount,
            input.reversed === true,
        )
        await tx.ficoApOpenItem.update({
            where: { id: input.openItemId },
            data: {
                openAmount: safeAmount,
                status,
                clearedAt:
                    status === 'CLEARED'
                        ? (input.clearingDate ?? new Date())
                        : null,
            },
        })
        return { openAmount: safeAmount, status }
    }

    private enrichOpenItemRow(item: any, asOfDate: Date) {
        const originalAmount = money(item.originalAmount)
        const openAmount = money(item.openAmount)
        const allocatedPayments = (item.paymentAllocations ?? []).reduce(
            (
                sum: Decimal,
                row: { amount: Decimal | number | string | null },
            ) => sum.plus(money(row.amount)),
            new Decimal(0),
        )
        const allocatedCredits = [
            ...(item.debitClearingAllocations ?? []),
            ...(item.creditClearingAllocations ?? []),
        ].reduce(
            (
                sum: Decimal,
                row: { amount: Decimal | number | string | null },
            ) => sum.plus(money(row.amount)),
            new Decimal(0),
        )
        const residualTransferredOut = (item.residualTransfersFrom ?? []).reduce(
            (
                sum: Decimal,
                row: { amount: Decimal | number | string | null },
            ) => sum.plus(money(row.amount)),
            new Decimal(0),
        )
        const clearedAmount = originalAmount.minus(openAmount).toDecimalPlaces(4)
        const derivedOpen = apDeriveOpenAmount({
            originalAmount,
            allocatedPayments,
            allocatedClearings: allocatedCredits,
            residualTransferredOut,
        })
        const cacheMatchesDerived =
            openAmount.minus(derivedOpen).abs().lte(MONEY_TOLERANCE)
        const signedOpenAmount =
            item.direction === 'DEBIT' ? openAmount.negated() : openAmount
        const overdueDays = item.dueDate
            ? Math.max(
                  0,
                  Math.floor(
                      (asOfDate.getTime() - new Date(item.dueDate).getTime()) /
                          86_400_000,
                  ),
              )
            : 0
        const lastClearing =
            [...(item.debitClearingAllocations ?? []), ...(item.creditClearingAllocations ?? [])]
                .map((row: any) => row.clearing)
                .filter(Boolean)
                .sort(
                    (a: any, b: any) =>
                        new Date(b.clearingDate).getTime() -
                        new Date(a.clearingDate).getTime(),
                )[0] ?? null
        const lastPayment =
            (item.paymentAllocations ?? [])
                .map((row: any) => row.payment)
                .filter(Boolean)
                .sort(
                    (a: any, b: any) =>
                        new Date(b.paymentDate).getTime() -
                        new Date(a.paymentDate).getTime(),
                )[0] ?? null

        return {
            ...item,
            originalAmount: originalAmount.toString(),
            openAmount: openAmount.toString(),
            clearedAmount: clearedAmount.toString(),
            allocatedPayments: allocatedPayments.toString(),
            allocatedCredits: allocatedCredits.toString(),
            residualTransferredOut: residualTransferredOut.toString(),
            parentOpenItemId: item.parentOpenItemId ?? null,
            residualChildren: item.residualChildren ?? [],
            signedOpenAmount: signedOpenAmount.toString(),
            overdueDays,
            isOverdue:
                ['OPEN', 'PARTIALLY_CLEARED'].includes(item.status) &&
                overdueDays > 0,
            clearingStatus: item.status,
            clearingDocumentReference:
                lastClearing?.clearingNumber ?? lastPayment?.paymentNumber ?? null,
            clearingDate:
                lastClearing?.clearingDate ??
                lastPayment?.paymentDate ??
                item.clearedAt ??
                null,
            reversalReference:
                item.document?.reversalJournalEntry?.documentNumber ?? null,
            sourceDocumentType: item.document?.documentType ?? null,
            sourceDocumentId:
                item.document?.sourceSupplierInvoiceId ?? item.documentId,
            documentNumber:
                item.document?.journalEntry?.documentNumber ??
                item.document?.referenceNumber ??
                null,
            supplierInvoiceReference:
                item.document?.sourceSupplierInvoice?.invoiceNumber ??
                item.document?.referenceNumber ??
                null,
            journalEntryId: item.document?.journalEntryId ?? null,
            journalEntry: item.document?.journalEntry ?? null,
            balanceIntegrityOk: cacheMatchesDerived,
            allocationTimeline: [
                ...(item.paymentAllocations ?? []).map((row: any) => ({
                    kind: 'PAYMENT' as const,
                    id: row.id,
                    amount: money(row.amount).toString(),
                    status: row.status,
                    allocationMode: row.allocationMode ?? 'PARTIAL',
                    residualOpenItemId: row.residualOpenItemId ?? null,
                    date:
                        row.allocationDate ??
                        row.payment?.paymentDate ??
                        row.createdAt,
                    reference: row.payment?.paymentNumber ?? null,
                    journalEntryId: row.payment?.journalEntryId ?? null,
                    createdBy: row.createdBy ?? null,
                })),
                ...(item.debitClearingAllocations ?? []).map((row: any) => ({
                    kind: 'CLEARING' as const,
                    role: 'DEBIT' as const,
                    id: row.id,
                    amount: money(row.amount).toString(),
                    status: row.status,
                    allocationMode: row.allocationMode ?? 'PARTIAL',
                    residualOpenItemId: row.residualOpenItemId ?? null,
                    date:
                        row.allocationDate ??
                        row.clearing?.clearingDate ??
                        row.createdAt,
                    reference: row.clearing?.clearingNumber ?? null,
                    journalEntryId: row.clearing?.journalEntryId ?? null,
                    createdBy: row.createdBy ?? null,
                })),
                ...(item.creditClearingAllocations ?? []).map((row: any) => ({
                    kind: 'CLEARING' as const,
                    role: 'CREDIT' as const,
                    id: row.id,
                    amount: money(row.amount).toString(),
                    status: row.status,
                    allocationMode: row.allocationMode ?? 'PARTIAL',
                    residualOpenItemId: row.residualOpenItemId ?? null,
                    date:
                        row.allocationDate ??
                        row.clearing?.clearingDate ??
                        row.createdAt,
                    reference: row.clearing?.clearingNumber ?? null,
                    journalEntryId: row.clearing?.journalEntryId ?? null,
                    createdBy: row.createdBy ?? null,
                })),
                ...(item.residualTransfersFrom ?? []).map((row: any) => ({
                    kind: 'RESIDUAL_OUT' as const,
                    id: row.id,
                    amount: money(row.amount).toString(),
                    status: row.status,
                    allocationMode: 'RESIDUAL_ITEM' as const,
                    residualOpenItemId: row.toOpenItemId,
                    date: row.transferDate ?? row.createdAt,
                    reference: row.toOpenItemId,
                    journalEntryId: null,
                    createdBy: row.createdBy ?? null,
                })),
            ].sort(
                (a, b) =>
                    new Date(a.date).getTime() - new Date(b.date).getTime(),
            ),
        }
    }

    private assertPaymentOpenItems(input: {
        openItems: Array<any>
        allocations: Array<{ openItemId: string; amount: Decimal }>
        companyId: string
        supplierId: string
        currencyCode: string
    }) {
        if (input.openItems.length !== input.allocations.length) {
            throw new BadRequestException('One or more AP open items were not found.')
        }
        for (const allocation of input.allocations) {
            const item = input.openItems.find((row) => row.id === allocation.openItemId)
            if (!item) throw new BadRequestException('AP open item not found.')
            if (item.companyId !== input.companyId || item.supplierId !== input.supplierId) {
                throw new BadRequestException('AP open item does not belong to this supplier and company.')
            }
            if (!['OPEN', 'PARTIALLY_CLEARED'].includes(item.status)) {
                throw new BadRequestException('AP open item is not available for clearing.')
            }
            if (item.direction !== 'CREDIT') {
                throw new BadRequestException('Supplier credits and advances require an AP netting process, not an outgoing payment.')
            }
            if (item.paymentBlocked || item.document?.paymentBlocked) {
                throw new BadRequestException('An AP open item is payment-blocked.')
            }
            if (item.currencyCode !== input.currencyCode) {
                throw new BadRequestException('All payment allocations must use the open-item currency.')
            }
            if (!allocation.amount.gt(0) || allocation.amount.gt(money(item.openAmount))) {
                throw new BadRequestException('Payment allocation exceeds the remaining open-item amount.')
            }
        }
    }

    private assertClearingOpenItems(input: {
        openItems: Array<any>
        allocations: Array<{
            debitOpenItemId: string
            creditOpenItemId: string
            amount: Decimal
        }>
        companyId: string
        supplierId: string
        currencyCode: string
    }) {
        const itemIds = new Set(
            input.allocations.flatMap((allocation) => [
                allocation.debitOpenItemId,
                allocation.creditOpenItemId,
            ]),
        )
        if (input.openItems.length !== itemIds.size) {
            throw new BadRequestException('One or more AP clearing open items were not found.')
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
                throw new BadRequestException('AP clearing open item not found.')
            }
            if (
                debitItem.companyId !== input.companyId ||
                creditItem.companyId !== input.companyId ||
                debitItem.supplierId !== input.supplierId ||
                creditItem.supplierId !== input.supplierId
            ) {
                throw new BadRequestException(
                    'AP clearing items must belong to the requested supplier and company.',
                )
            }
            if (debitItem.direction !== 'DEBIT' || creditItem.direction !== 'CREDIT') {
                throw new BadRequestException(
                    'AP clearing must pair a supplier credit/advance with a supplier liability.',
                )
            }
            if (
                !['OPEN', 'PARTIALLY_CLEARED'].includes(debitItem.status) ||
                !['OPEN', 'PARTIALLY_CLEARED'].includes(creditItem.status)
            ) {
                throw new BadRequestException('AP clearing item is not available for settlement.')
            }
            if (
                debitItem.currencyCode !== input.currencyCode ||
                creditItem.currencyCode !== input.currencyCode
            ) {
                throw new BadRequestException('AP clearing items must use the requested currency.')
            }
            if (
                debitItem.paymentBlocked ||
                creditItem.paymentBlocked ||
                debitItem.document?.paymentBlocked ||
                creditItem.document?.paymentBlocked
            ) {
                throw new BadRequestException('A payment-blocked AP item cannot be cleared.')
            }
            if (!debitItem.reconciliationAccountId || !creditItem.reconciliationAccountId) {
                throw new BadRequestException(
                    'AP clearing requires original supplier subledger account snapshots.',
                )
            }
        }
        for (const item of input.openItems) {
            const clearingAmount = applied.get(item.id) ?? new Decimal(0)
            if (!clearingAmount.gt(0) || clearingAmount.gt(money(item.openAmount))) {
                throw new BadRequestException(
                    'AP clearing allocation exceeds an open-item remaining amount.',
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

    private async lockAndLoadOpenItems(
        tx: Prisma.TransactionClient,
        allocations: Array<{ openItemId: string; amount: Decimal }>,
    ) {
        for (const allocation of allocations) {
            await tx.$queryRaw`
                SELECT id FROM fico_ap_open_items
                WHERE id = ${allocation.openItemId}
                FOR UPDATE
            `
        }
        return tx.ficoApOpenItem.findMany({
            where: { id: { in: allocations.map((allocation) => allocation.openItemId) } },
            include: { document: true },
        })
    }

    private async lockAndLoadOpenItemIds(
        tx: Prisma.TransactionClient,
        openItemIds: string[],
    ) {
        for (const openItemId of [...new Set(openItemIds)]) {
            await tx.$queryRaw`
                SELECT id FROM fico_ap_open_items
                WHERE id = ${openItemId}
                FOR UPDATE
            `
        }
        return tx.ficoApOpenItem.findMany({
            where: { id: { in: openItemIds } },
            include: { document: true },
        })
    }

    private paymentIdempotencyKey(
        dto: CreateFicoApPaymentDto,
        allocations: Array<{ openItemId: string; amount: Decimal }>,
    ) {
        if (dto.idempotencyKey?.trim()) {
            const raw = dto.idempotencyKey.trim()
            if (raw.startsWith('AP_PAYMENT:')) return raw
            return `AP_PAYMENT:${dto.companyId}:${raw}`
        }
        const signature = allocations
            .map((allocation) => `${allocation.openItemId}:${allocation.amount.toString()}`)
            .sort()
            .join('|')
        return [
            'AP_PAYMENT',
            dto.companyId,
            dto.supplierId,
            dto.paymentDate,
            dto.paymentReference?.trim() || '-',
            signature,
        ].join(':')
    }

    private addDays(date: Date, dueDays: number) {
        const result = new Date(date)
        result.setUTCDate(result.getUTCDate() + Math.max(0, Number(dueDays) || 0))
        return result
    }

    private apDueDateSnapshotReady: boolean | null = null

    private async hasDueDateSnapshot(): Promise<boolean> {
        if (this.apDueDateSnapshotReady !== null) return this.apDueDateSnapshotReady
        try {
            const rows = await this.prisma.$queryRawUnsafe<Array<{ ok: boolean }>>(
                `SELECT EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_name = 'fico_ap_documents'
                      AND column_name = 'paymentTermsSnapshot'
                ) AS ok`,
            )
            this.apDueDateSnapshotReady = Boolean(rows?.[0]?.ok)
        } catch {
            this.apDueDateSnapshotReady = false
        }
        return this.apDueDateSnapshotReady
    }

    /** Due date resolved from the terms applied at posting time, never later. */
    private resolveDueDate(input: {
        terms?: ApTermsLike | null
        baselineDate: Date
        postingDate?: Date | null
        goodsReceiptDate?: Date | null
        explicitDueDate?: Date | null
    }): { dueDate: Date; baselineMethod: string } {
        const method = input.terms?.baselineMethod ?? 'INVOICE_DATE'
        let baseline = input.baselineDate
        if (method === 'POSTING_DATE' && input.postingDate) baseline = input.postingDate
        if (method === 'GOODS_RECEIPT_DATE' && input.goodsReceiptDate) {
            baseline = input.goodsReceiptDate
        }
        // CONTRACTUAL baselines require an explicit due date; other methods always
        // recalculate from terms so supplier master changes never rewrite history
        // and unauthorized invoice due-date overrides cannot bypass terms.
        if (method === 'CONTRACTUAL') {
            if (!input.explicitDueDate) {
                throw new BadRequestException(
                    'Contractual payment terms require an explicit due date / baseline.',
                )
            }
            return { dueDate: day(input.explicitDueDate), baselineMethod: method }
        }
        const dueDate = this.addDays(baseline, Number(input.terms?.dueDays ?? 0))
        if (input.terms?.calendarRule === 'END_OF_MONTH') {
            const lastDay = new Date(
                Date.UTC(dueDate.getUTCFullYear(), dueDate.getUTCMonth() + 1, 0),
            )
            return { dueDate: lastDay, baselineMethod: method }
        }
        return { dueDate, baselineMethod: method }
    }

    private termsSnapshot(terms?: ApTermsLike | null): Prisma.InputJsonValue | undefined {
        if (!terms) return undefined
        return {
            id: terms.id ?? null,
            code: terms.code ?? null,
            kind: terms.kind ?? 'CUSTOM',
            dueDays: terms.dueDays,
            baselineMethod: terms.baselineMethod ?? 'INVOICE_DATE',
            calendarRule: terms.calendarRule ?? 'NET_DAYS',
            discountDays: terms.discountDays ?? null,
            discountPercent:
                terms.discountPercent != null
                    ? String(terms.discountPercent)
                    : null,
            effectiveFrom: terms.effectiveFrom
                ? terms.effectiveFrom.toISOString()
                : null,
            installmentRules: terms.installmentRules ?? null,
        } as Prisma.InputJsonValue
    }

    private async assertPaymentTerms(paymentTermsId: string | null | undefined) {
        if (!paymentTermsId) return
        const terms = await this.prisma.mmPaymentTerms.findFirst({
            where: { id: paymentTermsId, isActive: true, deletedAt: null },
            select: { id: true },
        })
        if (!terms) throw new BadRequestException('Active payment terms not found.')
    }

    private async assertTaxCodeForCompany(
        taxCodeId: string | null | undefined,
        companyId: string,
        type: 'purchase' | 'withholding',
    ) {
        if (!taxCodeId) return
        const code = await this.prisma.ficoTaxCode.findFirst({
            where: {
                id: taxCodeId,
                status: 'ACTIVE',
                OR: [{ companyId }, { companyId: null }],
                ...(type === 'purchase'
                    ? { isPurchaseApplicable: true }
                    : { taxType: 'WITHHOLDING_TAX' }),
            },
            select: { id: true },
        })
        if (!code) {
            throw new BadRequestException(`Active ${type} tax code not found for this company.`)
        }
    }

    async getReferenceData(
        companyId: string,
        supplierId: string | undefined,
        user: Actor,
    ) {
        await this.access.assertAccess(user, companyId)
        const enriched = await this.hasApFinancialFields()
        const settings = await this.prisma.ficoCompanyAccountingSettings.findUnique({
            where: { companyId },
            select: {
                companyId: true,
                chartOfAccountsId: true,
                baseCurrency: true,
                status: true,
                ...(enriched ? { bankVerificationRequired: true } : {}),
            },
        })
        const coaFilter = settings?.chartOfAccountsId
            ? { chartOfAccountsId: settings.chartOfAccountsId }
            : {}

        const [
            reconciliationAccounts,
            bankGlAccounts,
            bankRules,
            paymentTerms,
            purchaseTaxCodes,
            withholdingTaxCodes,
            supplierBankAccounts,
            bankApprovals,
        ] = await Promise.all([
            this.prisma.ficoGlAccount.findMany({
                where: {
                    ...coaFilter,
                    isReconciliationAccount: true,
                    reconciliationType: 'AP',
                    status: 'ACTIVE',
                },
                select: {
                    id: true,
                    accountCode: true,
                    accountName: true,
                    isPostingAccount: true,
                    status: true,
                },
                orderBy: { accountCode: 'asc' },
            }),
            this.prisma.ficoGlAccount.findMany({
                where: {
                    ...coaFilter,
                    status: 'ACTIVE',
                    isPostingAccount: true,
                    accountType: 'ASSET',
                    isReconciliationAccount: false,
                    OR: [
                        { accountCode: { startsWith: '10' } },
                        { accountName: { contains: 'Bank', mode: 'insensitive' } },
                        { accountName: { contains: 'Cash', mode: 'insensitive' } },
                    ],
                },
                select: { id: true, accountCode: true, accountName: true },
                orderBy: { accountCode: 'asc' },
            }),
            this.prisma.ficoAccountDeterminationRule.findMany({
                where: {
                    companyId,
                    status: 'ACTIVE',
                    transactionKeyCode: 'BANK_ACCOUNT',
                },
                select: {
                    id: true,
                    determinationCode: true,
                    name: true,
                    paymentMethodCode: true,
                    bankAccountId: true,
                },
                orderBy: { priority: 'asc' },
            }),
            this.prisma.mmPaymentTerms.findMany({
                where: { isActive: true, deletedAt: null },
                select: { id: true, code: true, name: true, dueDays: true },
                orderBy: { dueDays: 'asc' },
            }),
            this.prisma.ficoTaxCode.findMany({
                where: {
                    status: 'ACTIVE',
                    isPurchaseApplicable: true,
                    OR: [{ companyId }, { companyId: null }],
                },
                include: {
                    taxRates: {
                        where: { status: 'ACTIVE' },
                        orderBy: { effectiveFrom: 'desc' },
                        take: 1,
                    },
                },
                orderBy: { code: 'asc' },
            }),
            this.prisma.ficoTaxCode.findMany({
                where: {
                    status: 'ACTIVE',
                    taxType: 'WITHHOLDING_TAX',
                    OR: [{ companyId }, { companyId: null }],
                },
                include: {
                    taxRates: {
                        where: { status: 'ACTIVE' },
                        orderBy: { effectiveFrom: 'desc' },
                        take: 1,
                    },
                },
                orderBy: { code: 'asc' },
            }),
            supplierId
                ? this.prisma.mmSupplierBankAccount.findMany({
                      where: { supplierId, isActive: true },
                      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
                  })
                : Promise.resolve([]),
            supplierId
                ? this.prisma.ficoSupplierBankApproval.findMany({
                      where: {
                          companyId,
                          supplierCompanyAccount: { supplierId },
                      },
                      select: {
                          id: true,
                          supplierCompanyAccountId: true,
                          supplierBankAccountId: true,
                          companyId: true,
                          status: true,
                          isDefault: true,
                          approvedBy: true,
                          approvedAt: true,
                          remarks: true,
                          createdAt: true,
                          updatedAt: true,
                          ...(enriched
                              ? {
                                    verificationStatus: true,
                                    verifiedBy: true,
                                    verifiedAt: true,
                                    effectiveFrom: true,
                                }
                              : {}),
                          supplierBankAccount: true,
                      },
                  })
                : Promise.resolve([]),
        ])

        return {
            companyId,
            baseCurrency: settings?.baseCurrency ?? 'PHP',
            bankVerificationRequired: enriched
                ? Boolean((settings as any)?.bankVerificationRequired)
                : false,
            reconciliationAccounts,
            bankGlAccounts,
            bankRules,
            paymentTerms,
            purchaseTaxCodes,
            withholdingTaxCodes,
            supplierBankAccounts: supplierBankAccounts.map((bank) => ({
                ...bank,
                accountNumber: maskBankAccountNumber(bank.accountNumber),
            })),
            bankApprovals: bankApprovals.map((approval) => ({
                ...approval,
                supplierBankAccount: {
                    ...approval.supplierBankAccount,
                    accountNumber: maskBankAccountNumber(
                        approval.supplierBankAccount.accountNumber,
                    ),
                },
            })),
        }
    }

    async listDocuments(query: FicoApDocumentQueryDto, user: Actor) {
        await this.access.assertAccess(user, query.companyId)
        const where: Prisma.FicoApDocumentWhereInput = {
            companyId: query.companyId,
            ...(query.supplierId ? { supplierId: query.supplierId } : {}),
            ...(query.documentType ? { documentType: query.documentType } : {}),
            ...(query.status ? { status: query.status } : {}),
            ...(query.search?.trim()
                ? {
                      OR: [
                          {
                              referenceNumber: {
                                  contains: query.search.trim(),
                                  mode: 'insensitive',
                              },
                          },
                          {
                              supplier: {
                                  supplierName: {
                                      contains: query.search.trim(),
                                      mode: 'insensitive',
                                  },
                              },
                          },
                      ],
                  }
                : {}),
        }
        return this.prisma.ficoApDocument.findMany({
            where,
            include: {
                supplier: { select: { id: true, supplierCode: true, supplierName: true } },
                reconciliationAccount: {
                    select: { id: true, accountCode: true, accountName: true },
                },
                taxCode: { select: { id: true, code: true, name: true } },
                withholdingTaxCode: { select: { id: true, code: true, name: true } },
                sourceSupplierInvoice: { select: { id: true, invoiceNumber: true } },
                journalEntry: { select: { id: true, documentNumber: true, status: true } },
                reversalJournalEntry: { select: { id: true, documentNumber: true } },
                openItem: {
                    select: {
                        id: true,
                        direction: true,
                        originalAmount: true,
                        openAmount: true,
                        status: true,
                        paymentBlocked: true,
                        dueDate: true,
                    },
                },
                _count: { select: { grirAllocations: true } },
            },
            orderBy: [{ postingDate: 'desc' }, { createdAt: 'desc' }],
        })
    }

    /**
     * Operational due-date correction. The posted journal and its amounts are never
     * modified; the change is recorded on the subledger and in the audit log.
     */
    async changeDueDate(
        documentId: string,
        dto: ChangeFicoApDueDateDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const newDueDate = day(dto.dueDate)
        const reason = dto.reason.trim()
        const snapshotReady = await this.hasDueDateSnapshot()
        return this.prisma.$transaction(async (tx) => {
            const document = await tx.ficoApDocument.findFirst({
                where: { id: documentId, companyId: dto.companyId },
                select: { id: true, dueDate: true, status: true },
            })
            if (!document) throw new NotFoundException('AP document not found.')
            if (document.status !== 'POSTED') {
                throw new BadRequestException(
                    'Only a posted AP document can have its due date adjusted.',
                )
            }
            if (!reason) {
                throw new BadRequestException(
                    'A justification reason is required to change a posted due date.',
                )
            }
            const updated = await tx.ficoApDocument.update({
                where: { id: documentId },
                data: {
                    dueDate: newDueDate,
                    ...(snapshotReady
                        ? {
                              dueDateChangedReason: reason,
                              dueDateChangedBy: user?.id ?? null,
                              dueDateChangedAt: new Date(),
                          }
                        : {}),
                },
                select: {
                    id: true,
                    dueDate: true,
                    referenceNumber: true,
                    ...(snapshotReady ? { paymentTermsSnapshot: true } : {}),
                },
            })
            await tx.ficoApOpenItem.updateMany({
                where: { documentId },
                data: { dueDate: newDueDate },
            })
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId: dto.companyId,
                    actorId: user?.id ?? null,
                    action: 'AP_DUE_DATE_CHANGE',
                    entityType: 'FicoApDocument',
                    entityId: documentId,
                    previousValues: { dueDate: document.dueDate },
                    newValues: { dueDate: newDueDate },
                    reason,
                },
            })
            return updated
        })
    }

    async getDocument(documentId: string, companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const document = await this.prisma.ficoApDocument.findFirst({
            where: { id: documentId, companyId },
            include: {
                supplier: { select: { id: true, supplierCode: true, supplierName: true } },
                reconciliationAccount: {
                    select: { id: true, accountCode: true, accountName: true },
                },
                taxCode: { select: { id: true, code: true, name: true } },
                withholdingTaxCode: { select: { id: true, code: true, name: true } },
                sourceSupplierInvoice: {
                    select: { id: true, invoiceNumber: true, purchaseOrderId: true },
                },
                journalEntry: {
                    include: {
                        lines: {
                            include: {
                                glAccount: {
                                    select: { id: true, accountCode: true, accountName: true },
                                },
                            },
                            orderBy: { lineNumber: 'asc' },
                        },
                    },
                },
                reversalJournalEntry: { select: { id: true, documentNumber: true } },
                openItem: {
                    include: {
                        paymentAllocations: {
                            include: {
                                payment: {
                                    select: {
                                        id: true,
                                        paymentNumber: true,
                                        paymentDate: true,
                                        status: true,
                                    },
                                },
                            },
                        },
                    },
                },
                grirAllocations: true,
            },
        })
        if (!document) throw new NotFoundException('AP document not found.')
        return document
    }

    async listPayments(query: FicoApPaymentQueryDto, user: Actor) {
        await this.access.assertAccess(user, query.companyId)
        return this.prisma.ficoApPayment.findMany({
            where: {
                companyId: query.companyId,
                ...(query.supplierId ? { supplierId: query.supplierId } : {}),
                ...(query.status ? { status: query.status } : {}),
            },
            include: {
                supplier: { select: { id: true, supplierCode: true, supplierName: true } },
                journalEntry: { select: { id: true, documentNumber: true, status: true } },
                reversalJournalEntry: { select: { id: true, documentNumber: true } },
                supplierBankApproval: {
                    include: {
                        supplierBankAccount: {
                            select: {
                                id: true,
                                bankName: true,
                                accountNumber: true,
                            },
                        },
                    },
                },
                allocations: {
                    include: {
                        openItem: {
                            select: {
                                id: true,
                                itemType: true,
                                document: { select: { id: true, referenceNumber: true } },
                            },
                        },
                    },
                },
            },
            orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
        })
    }

    async listClearings(query: FicoApClearingQueryDto, user: Actor) {
        await this.access.assertAccess(user, query.companyId)
        return this.prisma.ficoApClearing.findMany({
            where: {
                companyId: query.companyId,
                ...(query.supplierId ? { supplierId: query.supplierId } : {}),
                ...(query.status ? { status: query.status } : {}),
            },
            include: {
                supplier: { select: { id: true, supplierCode: true, supplierName: true } },
                journalEntry: { select: { id: true, documentNumber: true, status: true } },
                reversalJournalEntry: { select: { id: true, documentNumber: true } },
                allocations: {
                    include: {
                        debitOpenItem: {
                            select: {
                                id: true,
                                itemType: true,
                                document: { select: { id: true, referenceNumber: true } },
                            },
                        },
                        creditOpenItem: {
                            select: {
                                id: true,
                                itemType: true,
                                document: { select: { id: true, referenceNumber: true } },
                            },
                        },
                    },
                },
            },
            orderBy: [{ clearingDate: 'desc' }, { createdAt: 'desc' }],
        }).then((rows) =>
            rows.map((row) => ({
                ...row,
                totalAmount: money(row.totalAmount).toString(),
                allocations: row.allocations.map((allocation) => ({
                    ...allocation,
                    amount: money(allocation.amount).toString(),
                    allocationMode: allocation.allocationMode,
                    residualOpenItemId: allocation.residualOpenItemId,
                    companyCurrencyAmount: allocation.companyCurrencyAmount
                        ? money(allocation.companyCurrencyAmount).toString()
                        : null,
                })),
            })),
        )
    }

    async listHistoricalMigrationRuns(companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        return this.prisma.ficoHistoricalBackpostingRun.findMany({
            where: { companyId },
            include: {
                _count: { select: { apDocuments: true } },
                apDocuments: {
                    select: {
                        id: true,
                        supplierId: true,
                        referenceNumber: true,
                        liabilityAmount: true,
                        currencyCode: true,
                        status: true,
                    },
                    take: 50,
                },
            },
            orderBy: { createdAt: 'desc' },
        })
    }

    async setOpenItemPaymentBlock(
        openItemId: string,
        dto: SetFicoApPaymentBlockDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const item = await this.prisma.ficoApOpenItem.findUnique({
            where: { id: openItemId },
            include: { document: true },
        })
        if (!item || item.companyId !== dto.companyId) {
            throw new NotFoundException('AP open item not found.')
        }
        if (!['OPEN', 'PARTIALLY_CLEARED'].includes(item.status)) {
            throw new BadRequestException(
                'Only open or partially cleared AP items can change payment block status.',
            )
        }
        const reason = dto.reason?.trim() || null
        await this.prisma.$transaction(async (tx) => {
            await tx.ficoApOpenItem.update({
                where: { id: openItemId },
                data: { paymentBlocked: dto.blocked },
            })
            await tx.ficoApDocument.update({
                where: { id: item.documentId },
                data: { paymentBlocked: dto.blocked },
            })
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId: dto.companyId,
                    actorId: user?.id ?? null,
                    action: dto.blocked
                        ? 'AP_OPEN_ITEM_PAYMENT_BLOCK'
                        : 'AP_OPEN_ITEM_PAYMENT_UNBLOCK',
                    entityType: 'FicoApOpenItem',
                    entityId: openItemId,
                    previousValues: { paymentBlocked: item.paymentBlocked },
                    newValues: { paymentBlocked: dto.blocked },
                    reason,
                },
            })
        })
        return this.prisma.ficoApOpenItem.findUnique({
            where: { id: openItemId },
            include: {
                supplier: { select: { id: true, supplierCode: true, supplierName: true } },
                document: { select: { id: true, referenceNumber: true, paymentBlocked: true } },
            },
        })
    }

    async getGrIrReconciliation(companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const [grirRules, grLines, postedAllocations, supplierReturns] = await Promise.all([
            this.prisma.ficoAccountDeterminationRule.findMany({
                where: {
                    companyId,
                    status: 'ACTIVE',
                    transactionKeyCode: { in: ['GR_IR', 'SUPPLIER_INVOICE'] },
                },
                include: {
                    lines: {
                        include: {
                            glAccount: {
                                select: { id: true, accountCode: true, accountName: true },
                            },
                        },
                    },
                },
            }),
            this.prisma.mmGoodsReceiptLine.findMany({
                where: {
                    receipt: {
                        companyId,
                        status: 'POSTED',
                        receiptPurpose: 'PROCUREMENT',
                    },
                },
                include: {
                    receipt: {
                        select: {
                            id: true,
                            documentNumber: true,
                            postingDate: true,
                            supplierId: true,
                            supplier: {
                                select: { id: true, supplierCode: true, supplierName: true },
                            },
                            purchaseOrder: { select: { id: true, poNumber: true } },
                        },
                    },
                    material: { select: { id: true, materialCode: true, materialName: true } },
                },
                orderBy: { receipt: { postingDate: 'desc' } },
            }),
            this.prisma.ficoApGrIrAllocation.findMany({
                where: {
                    document: { companyId, status: 'POSTED' },
                },
                select: {
                    goodsReceiptLineId: true,
                    allocatedQuantity: true,
                    allocatedAmount: true,
                },
            }),
            this.prisma.mmSupplierReturnLine.findMany({
                where: {
                    goodsReceiptLineId: { not: null },
                    supplierReturn: {
                        companyId,
                        status: { in: ['POSTED', 'SHIPPED', 'CLOSED', 'COMPLETED'] },
                    },
                },
                select: {
                    goodsReceiptLineId: true,
                    quantity: true,
                    unitCost: true,
                },
            }),
        ])

        const grirAccountMap = new Map<
            string,
            { id: string; accountCode: string; accountName: string }
        >()
        for (const rule of grirRules) {
            for (const line of rule.lines) {
                if (
                    (rule.transactionKeyCode === 'GR_IR' && line.side === 'CREDIT') ||
                    (rule.transactionKeyCode === 'SUPPLIER_INVOICE' && line.side === 'DEBIT')
                ) {
                    grirAccountMap.set(line.glAccount.id, line.glAccount)
                }
            }
        }

        const grirAccountIds = [...grirAccountMap.keys()]
        const glRows = grirAccountIds.length
            ? await this.prisma.ficoJournalEntryLine.groupBy({
                  by: ['glAccountId'],
                  where: {
                      companyId,
                      glAccountId: { in: grirAccountIds },
                      journalEntry: { status: 'POSTED' },
                  },
                  _sum: { debitAmount: true, creditAmount: true },
              })
            : []
        const glByAccount = new Map(
            glRows.map((row) => [
                row.glAccountId,
                money(row._sum.creditAmount).minus(money(row._sum.debitAmount)),
            ]),
        )
        const grirAccounts = [...grirAccountMap.values()].map((acc) => ({
            ...acc,
            balance: glByAccount.get(acc.id) ?? new Decimal(0),
        }))
        const grirGlBalance = grirAccounts.reduce(
            (sum, acc) => sum.plus(acc.balance),
            new Decimal(0),
        )

        const invoicedMap = new Map<string, { qty: Decimal; amount: Decimal }>()
        for (const alloc of postedAllocations) {
            const cur = invoicedMap.get(alloc.goodsReceiptLineId) ?? {
                qty: new Decimal(0),
                amount: new Decimal(0),
            }
            cur.qty = cur.qty.plus(money(alloc.allocatedQuantity))
            cur.amount = cur.amount.plus(money(alloc.allocatedAmount))
            invoicedMap.set(alloc.goodsReceiptLineId, cur)
        }

        const returnedMap = new Map<string, { qty: Decimal; amount: Decimal }>()
        for (const ret of supplierReturns) {
            if (!ret.goodsReceiptLineId) continue
            const cur = returnedMap.get(ret.goodsReceiptLineId) ?? {
                qty: new Decimal(0),
                amount: new Decimal(0),
            }
            const qty = money(ret.quantity)
            cur.qty = cur.qty.plus(qty)
            cur.amount = cur.amount.plus(qty.mul(money(ret.unitCost)))
            returnedMap.set(ret.goodsReceiptLineId, cur)
        }

        const items = grLines.map((line) => {
            const receivedQty = money(line.quantity)
            const receivedAmount = money(line.totalCost)
            const invoiced = invoicedMap.get(line.id) ?? {
                qty: new Decimal(0),
                amount: new Decimal(0),
            }
            const returned = returnedMap.get(line.id) ?? {
                qty: new Decimal(0),
                amount: new Decimal(0),
            }
            const openQty = receivedQty.minus(invoiced.qty).minus(returned.qty)
            const openAmount = receivedAmount
                .minus(invoiced.amount)
                .minus(returned.amount)
                .toDecimalPlaces(4)
            return {
                goodsReceiptLineId: line.id,
                goodsReceiptId: line.receipt.id,
                goodsReceiptNumber: line.receipt.documentNumber,
                postingDate: line.receipt.postingDate,
                poNumber: line.receipt.purchaseOrder?.poNumber ?? null,
                supplierId: line.receipt.supplierId,
                supplier: line.receipt.supplier,
                material: line.material,
                receivedQuantity: receivedQty,
                invoicedQuantity: invoiced.qty,
                returnedQuantity: returned.qty,
                openQuantity: openQty,
                receivedAmount,
                invoicedAmount: invoiced.amount,
                returnedAmount: returned.amount,
                openAmount,
            }
        })

        const expectedGrIrBalance = items
            .reduce((sum, item) => sum.plus(item.openAmount), new Decimal(0))
            .toDecimalPlaces(4)
        const variance = grirGlBalance.minus(expectedGrIrBalance).toDecimalPlaces(4)

        return {
            companyId,
            grirAccounts,
            grirGlBalance,
            expectedGrIrBalance,
            variance,
            reconciled: variance.abs().lte(MONEY_TOLERANCE),
            openItems: items.filter((item) => item.openAmount.abs().gt(MONEY_TOLERANCE)),
            items,
        }
    }
}
