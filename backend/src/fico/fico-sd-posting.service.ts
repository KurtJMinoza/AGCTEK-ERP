import { BadRequestException, Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import type { MmAccountingDispatchPayload } from '../mm/common/mm-accounting-event.types'
import { PrismaService } from '../prisma/prisma.service'
import { FicoAccountResolutionService } from './fico-account-resolution.service'
import { FicoTreasuryPaymentResolutionService } from './fico-treasury-payment-resolution.service'
import {
    companyDefaultForSdRole,
    loadCompanyGlDefaults,
} from './fico-company-gl-defaults'
import { ficoTransactionKeyForPaymentMethod } from './fico-treasury-payment-determination.policy'
import {
    type SalesRevenueMaterialContext,
    salesRevenueBucketKey,
    FicoSdSalesRevenueResolutionService,
} from './fico-sd-sales-revenue-resolution'
import { externalPlatformFeeDeterminationKey } from '../sd/external-platform-configuration.constants'

type FlatLine = {
    glAccountId: string
    debit: Decimal
    credit: Decimal
    description: string
}

type SdSalePayload = {
    tenders?: Array<{
        method: string
        amount: string
        status?: string
        verificationStatus?: string
    }>
    outstandingBalance?: string
    totalAmount: string
    taxAmount?: string
    orderNumber: string
    receiptNumber?: string
    salesOrderId: string
    branchId?: string | null
}

function isCashLikePaymentMethod(methodCode: string): boolean {
    const upper = methodCode.trim().toUpperCase()
    return upper === 'CASH' || upper === 'PETTY_CASH'
}

function isPaidTender(
    status: string | undefined,
    verificationStatus?: string,
): boolean {
    const normalized = (status ?? 'Paid').trim().toUpperCase()
    const verification = (verificationStatus ?? '').trim().toUpperCase()
    return (
        normalized === 'PAID' ||
        normalized === 'COMPLETED' ||
        normalized === 'SETTLED'
    ) && (!verification || verification === 'VERIFIED')
}

@Injectable()
export class FicoSdPostingService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly accountResolution: FicoAccountResolutionService,
        private readonly treasuryPayment: FicoTreasuryPaymentResolutionService,
        private readonly salesRevenueResolution: FicoSdSalesRevenueResolutionService,
    ) {}

    isSdAccountingPayload(payload: MmAccountingDispatchPayload): boolean {
        return (
            payload.sourceModule === 'SD' ||
            payload.eventType.startsWith('Pos') ||
            payload.eventType === 'ExtPlatformSaleApproved' ||
            payload.eventType === 'ExtPlatformFeesIncurred' ||
            payload.eventType === 'ExtPlatformFeeAccrued' ||
            payload.eventType === 'ExtPlatformSaleVoided' ||
            payload.eventType === 'SdCustomerCollection' ||
            payload.eventType === 'SdSalesReturnRefundPaid' ||
            payload.eventType === 'SdSalesReturnCreditMemo'
        )
    }

    async resolveFlatLines(
        payload: MmAccountingDispatchPayload,
    ): Promise<FlatLine[]> {
        if (payload.eventType === 'PosSaleCompleted') {
            return this.posSaleLines(payload)
        }
        if (payload.eventType === 'ExtPlatformSaleApproved') {
            return this.extPlatformSaleLines(payload)
        }
        if (
            payload.eventType === 'ExtPlatformFeesIncurred' ||
            payload.eventType === 'ExtPlatformFeeAccrued'
        ) {
            return this.extPlatformFeeLines(payload)
        }
        if (payload.eventType === 'PosCollectionCompleted') {
            return this.posCollectionLines(payload)
        }
        if (payload.eventType === 'SdSalesReturnRefundPaid') {
            return this.salesReturnRefundLines(payload)
        }
        if (payload.eventType === 'SdCustomerCollection') {
            return this.sdInvoiceCollectionLines(payload)
        }
        if (payload.eventType === 'PosSaleRefunded') {
            return this.posSaleRefundLines(payload)
        }
        if (payload.eventType === 'PosCustomerDepositCompleted') {
            return this.posCustomerDepositLines(payload)
        }
        if (payload.eventType === 'SdSalesReturnCreditMemo') {
            return this.sdSalesReturnCreditMemoLines(payload)
        }
        throw new BadRequestException(
            `SD automatic posting is not implemented for ${payload.eventType}.`,
        )
    }

    private async extPlatformFeeLines(
        payload: MmAccountingDispatchPayload,
    ): Promise<FlatLine[]> {
        const data = payload as MmAccountingDispatchPayload & {
            fees?: Array<{
                code: string
                classification: string
                amount: string
                taxAmount?: string
                debitAccountId?: string | null
                offsetAccountId?: string | null
                offsetDeterminationKey: string
                taxCodeId?: string | null
                taxTreatment?: string
                settlementDeductible: boolean
            }>
            transactionNumber: string
            transactionId: string
        }
        if (!Array.isArray(data.fees) || !data.fees.length) {
            throw new BadRequestException('No confirmed platform fee snapshots were supplied for posting.')
        }
        const lines: FlatLine[] = []
        const settings = await this.prisma.ficoCompanyAccountingSettings.findUnique({
            where: { companyId: payload.companyId },
            select: { chartOfAccountsId: true, defaultCostOfGoodsSoldAccountId: true },
        })
        if (!settings?.chartOfAccountsId) throw new BadRequestException('Company FICO chart of accounts is not configured.')
        const source = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: data.transactionId },
            select: { currency: true, salesSource: { select: { code: true } } },
        })
        for (const fee of data.fees) {
            const amount = new Decimal(fee.amount)
            if (!amount.gt(0)) continue
            const offsetKey = fee.offsetDeterminationKey ?? 'CUSTOMER_RECON'
            let offsetAccountId: string | null = null
            if (offsetKey === 'CUSTOMER_RECON') {
                const marketplaceAr = await this.prisma.ficoArDocument.findUnique({
                    where: { sourceExtPlatformTransactionId: data.transactionId },
                    select: { companyId: true, reconciliationAccountId: true, openItem: { select: { id: true } } },
                })
                if (!marketplaceAr || marketplaceAr.companyId !== payload.companyId || !marketplaceAr.openItem || !marketplaceAr.reconciliationAccountId) {
                    throw new BadRequestException('Marketplace AR open item and counterparty reconciliation account must be attached before platform fees can be posted; retry revenue accounting first.')
                }
                offsetAccountId = marketplaceAr.reconciliationAccountId
            } else {
                const offsetTransactionKey = offsetKey === 'PAYMENT_CLEARING'
                    ? 'PAYMENT_CLEARING'
                    : offsetKey === 'FEES_PAYABLE'
                      ? 'MARKETPLACE_FEES_PAYABLE'
                      : null
                if (!offsetTransactionKey) throw new BadRequestException(`Fee ${fee.code} has an unsupported offset determination.`)
                if (fee.offsetAccountId) {
                    offsetAccountId = fee.offsetAccountId
                } else {
                    const resolvedOffset = await this.accountResolution.resolveDetermination({
                        companyId: payload.companyId,
                        sourceModule: 'SD',
                        postingDate: payload.postingDate,
                        currencyCode: source?.currency ?? payload.currencyCode,
                        transactionKey: offsetTransactionKey,
                        dimensions: { salesChannelCode: source?.salesSource.code },
                    })
                    offsetAccountId = (offsetKey === 'FEES_PAYABLE'
                        ? resolvedOffset.resolution.creditLines[0]?.glAccountId
                        : resolvedOffset.resolution.debitLines[0]?.glAccountId) ?? resolvedOffset.glAccountId
                }
                if (!offsetAccountId) throw new BadRequestException(`No FICO ${offsetKey} account is determined for fee ${fee.code}.`)
            }
            const offset = offsetAccountId ? await this.prisma.ficoGlAccount.findFirst({
                where: {
                    id: offsetAccountId,
                    chartOfAccountsId: settings.chartOfAccountsId,
                    status: 'ACTIVE',
                    isPostingAccount: true,
                    allowAutomaticPosting: true,
                    companyAssignments: { some: { companyId: payload.companyId, postingEnabled: true } },
                },
                select: { id: true, accountType: true, isReconciliationAccount: true, reconciliationType: true },
            }) : null
            if (!offset) throw new BadRequestException(`Fee ${fee.code} offset G/L is inactive or unavailable in the company chart.`)
            if (offsetKey === 'CUSTOMER_RECON') {
                if (!offset.isReconciliationAccount || !['AR', 'CUSTOMER'].includes(offset.reconciliationType ?? '')) throw new BadRequestException('Marketplace receivable G/L is invalid for the AR subledger.')
            } else if (offset.isReconciliationAccount || (offsetKey === 'FEES_PAYABLE' ? offset.accountType !== 'LIABILITY' : !['ASSET', 'LIABILITY'].includes(offset.accountType))) {
                throw new BadRequestException(`Fee ${fee.code} offset account is not eligible for ${offsetKey}.`)
            }
            const withholdingDebit = fee.classification === 'WITHHOLDING_TAX' || fee.taxTreatment === 'CREDITABLE_WITHHOLDING_TAX'
            const inputTaxDeduction = fee.classification === 'VAT_ON_PLATFORM_FEE'
            const prepaidAdvertising = fee.classification === 'PREPAID_ADVERTISING'
            const taxCode = fee.taxCodeId ? await this.prisma.ficoTaxCode.findFirst({ where: { id: fee.taxCodeId, status: 'ACTIVE', OR: [{ companyId: payload.companyId }, { companyId: null }] }, select: { inputTaxGlAccountId: true, withholdingReceivableGlAccountId: true } }) : null
            const resolved = withholdingDebit || inputTaxDeduction || fee.debitAccountId ? null : await this.accountResolution.resolveDetermination({
                companyId: payload.companyId,
                sourceModule: 'SD',
                postingDate: payload.postingDate,
                currencyCode: source?.currency ?? payload.currencyCode,
                transactionKey: externalPlatformFeeDeterminationKey(fee.classification),
                dimensions: { salesChannelCode: source?.salesSource.code },
            })
            const taxAssetAccountId = withholdingDebit ? taxCode?.withholdingReceivableGlAccountId : taxCode?.inputTaxGlAccountId
            if ((withholdingDebit || inputTaxDeduction) && fee.debitAccountId && taxAssetAccountId && fee.debitAccountId !== taxAssetAccountId) {
                throw new BadRequestException(`Fee ${fee.code} debit assignment must match its FICO tax asset account.`)
            }
            const accountId = withholdingDebit || inputTaxDeduction
                ? taxAssetAccountId ?? fee.debitAccountId
                : fee.debitAccountId ?? resolved?.resolution.debitLines[0]?.glAccountId ?? resolved?.glAccountId
            if (!accountId) throw new BadRequestException(`No FICO ${withholdingDebit ? 'withholding tax asset' : 'marketplace fee expense'} account is determined for ${fee.code}. Configure the account through FICO Centralized Account Determination.`)
            const debit = await this.prisma.ficoGlAccount.findFirst({
                where: { id: accountId, chartOfAccountsId: settings.chartOfAccountsId, status: 'ACTIVE', isPostingAccount: true, allowAutomaticPosting: true, companyAssignments: { some: { companyId: payload.companyId, postingEnabled: true } } },
                select: { id: true, chartOfAccountsId: true, accountType: true, isReconciliationAccount: true, accountName: true, accountGroup: { select: { name: true, code: true } } },
            })
            const cogsOrInventory = debit && (debit.id === settings.defaultCostOfGoodsSoldAccountId || /cost.of.goods|inventory|shrinkage|write.off/i.test(`${debit.accountName} ${debit.accountGroup.name} ${debit.accountGroup.code}`))
            const assetDebit = withholdingDebit || inputTaxDeduction || prepaidAdvertising
            const expectedDebitType = assetDebit ? 'ASSET' : 'EXPENSE'
            if (!debit || debit.isReconciliationAccount || debit.accountType !== expectedDebitType || (!assetDebit && cogsOrInventory)) throw new BadRequestException(`FICO resolved an account that is invalid for marketplace ${withholdingDebit ? 'withholding tax' : inputTaxDeduction ? 'input VAT' : prepaidAdvertising ? 'prepaid advertising' : 'fee expense'} ${fee.code}. Configure the matching account purpose in FICO; COGS and inventory accounts cannot be used.`)
            const tax = withholdingDebit || inputTaxDeduction ? new Decimal(0) : new Decimal(fee.taxAmount ?? 0)
            const feeExpense = withholdingDebit || inputTaxDeduction ? new Decimal(0) : amount.minus(tax)
            if (withholdingDebit || inputTaxDeduction) {
                lines.push({
                    glAccountId: debit.id,
                    debit: amount,
                    credit: new Decimal(0),
                    description: `${withholdingDebit ? 'Creditable withholding tax asset' : 'Recoverable input tax'} · ${fee.code} · ${data.transactionNumber}`,
                })
            }
            if (feeExpense.gt(0)) {
                lines.push({
                    glAccountId: debit.id,
                    debit: feeExpense,
                    credit: new Decimal(0),
                    description: `${prepaidAdvertising ? 'Prepaid advertising' : fee.classification} · ${fee.code} · ${data.transactionNumber}`,
                })
            }
            if (tax.gt(0)) {
                if (!fee.taxCodeId) throw new BadRequestException(`Platform fee ${fee.code} has tax but no FICO tax code.`)
                const taxCode = await this.prisma.ficoTaxCode.findFirst({
                    where: { id: fee.taxCodeId, status: 'ACTIVE', OR: [{ companyId: payload.companyId }, { companyId: null }] },
                    select: { inputTaxGlAccountId: true, withholdingReceivableGlAccountId: true, taxType: true },
                })
                const taxAccountId = fee.classification === 'WITHHOLDING_TAX' || fee.taxTreatment === 'CREDITABLE_WITHHOLDING_TAX'
                    ? taxCode?.withholdingReceivableGlAccountId
                    : taxCode?.inputTaxGlAccountId
                if (!taxCode || !taxAccountId) throw new BadRequestException(`Fee tax code for ${fee.code} has no active tax asset account determination.`)
                if ((fee.classification === 'WITHHOLDING_TAX' || fee.taxTreatment === 'CREDITABLE_WITHHOLDING_TAX') && fee.debitAccountId !== taxAccountId) {
                    throw new BadRequestException(`Withholding fee ${fee.code} debit assignment must match the tax code's creditable withholding asset account.`)
                }
                const taxAccount = await this.prisma.ficoGlAccount.findFirst({
                    where: {
                        id: taxAccountId,
                        status: 'ACTIVE',
                        isPostingAccount: true,
                        allowAutomaticPosting: true,
                        accountType: 'ASSET',
                        companyAssignments: { some: { companyId: payload.companyId, postingEnabled: true } },
                    },
                    select: { id: true, chartOfAccountsId: true },
                })
                if (!taxAccount || taxAccount.chartOfAccountsId !== debit.chartOfAccountsId) {
                    throw new BadRequestException(`Fee tax asset account for ${fee.code} is inactive or outside the company chart.`)
                }
                lines.push({ glAccountId: taxAccount.id, debit: tax, credit: new Decimal(0), description: `Tax asset · ${fee.code} · ${data.transactionNumber}` })
            }
            lines.push({
                glAccountId: offset.id,
                debit: new Decimal(0),
                credit: amount,
                description: `Marketplace deduction · ${fee.code} · ${data.transactionNumber}`,
            })
        }
        return lines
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
            CASH_ON_HAND: 'CASH_ON_HAND',
            CUSTOMER_PAYMENT: 'PAYMENT_CLEARING',
            CUSTOMER_ADVANCE: 'CUSTOMER_ADVANCE',
            BANK_CHARGES: 'BANK_CHARGES',
            SALES_RETURN: 'SALES_RETURN',
            SALES_DISCOUNT: 'SALES_DISCOUNT',
        }
        return map[transactionType] ?? transactionType
    }

    /** Optional determination — missing mapping returns null (net-revenue fallback). */
    private async tryResolveRuleAccount(
        companyId: string,
        postingDate: Date,
        currency: string,
        transactionType: string,
        side: 'DEBIT' | 'CREDIT',
    ): Promise<string | null> {
        try {
            return await this.resolveRuleAccount(
                companyId,
                postingDate,
                currency,
                transactionType,
                side,
                null,
            )
        } catch {
            return null
        }
    }

    private async merchantFeeParts(methodCode: string, gross: Prisma.Decimal) {
        const method = await this.prisma.sdPaymentMethod.findUnique({
            where: { code: methodCode },
            select: { merchantFeeRate: true, merchantFeeFlat: true },
        })
        let fee = new Decimal(0)
        if (method?.merchantFeeFlat) {
            fee = fee.plus(method.merchantFeeFlat)
        }
        if (method?.merchantFeeRate) {
            fee = fee.plus(gross.mul(method.merchantFeeRate).div(100))
        }
        fee = fee.toDecimalPlaces(4)
        return { gross, net: gross.minus(fee), fee }
    }

    private async pushTenderSettlementDebits(
        lines: FlatLine[],
        input: {
            companyId: string
            chartId: string
            postingDate: Date
            currency: string
            cashFallbackId: string | null
            branchId?: string | null
            label: string
        },
        tender: { method: string; amount: string },
    ) {
        const gross = new Decimal(tender.amount)
        if (gross.lte(0)) return
        const { net, fee } = await this.merchantFeeParts(tender.method, gross)
        const glAccountId = await this.resolvePaymentClearingAccount(
            input.companyId,
            input.chartId,
            tender.method,
            input.postingDate,
            input.currency,
            input.cashFallbackId,
            input.branchId,
        )
        lines.push({
            glAccountId,
            debit: net,
            credit: new Decimal(0),
            description: `${input.label} · ${tender.method}`,
        })
        if (fee.gt(0)) {
            const feeAccountId = await this.resolveRuleAccount(
                input.companyId,
                input.postingDate,
                input.currency,
                'BANK_CHARGES',
                'DEBIT',
                null,
            )
            lines.push({
                glAccountId: feeAccountId,
                debit: fee,
                credit: new Decimal(0),
                description: `Merchant fee · ${tender.method}`,
            })
        }
    }

    private async resolveRuleAccount(
        companyId: string,
        postingDate: Date,
        currency: string,
        transactionType: string,
        side: 'DEBIT' | 'CREDIT',
        fallbackAccountId: string | null,
        dimensions?: Record<string, string | undefined>,
    ): Promise<string> {
        const transactionKey = this.transactionKeyForType(transactionType)
        try {
            const resolved = await this.accountResolution.resolveDetermination({
                companyId,
                sourceModule: 'SD',
                postingDate,
                currencyCode: currency,
                transactionKey,
                dimensions: dimensions ?? {},
            })
            const lines =
                side === 'DEBIT'
                    ? resolved.resolution.debitLines
                    : resolved.resolution.creditLines
            if (lines[0]?.glAccountId) return lines[0].glAccountId
            if (resolved.glAccountId) return resolved.glAccountId
            if (fallbackAccountId) return fallbackAccountId
            const defaults = await loadCompanyGlDefaults(this.prisma, companyId)
            const companyFallback = companyDefaultForSdRole(
                defaults,
                transactionType as 'ACCOUNTS_RECEIVABLE',
            )
            if (companyFallback) return companyFallback
            throw new BadRequestException(
                `No G/L account could be resolved for SD ${transactionType} (${side}).`,
            )
        } catch (error) {
            if (
                dimensions?.valuationClassId?.trim() ||
                dimensions?.materialTypeCode?.trim() ||
                dimensions?.materialGroupCode?.trim() ||
                dimensions?.paymentMethodCode?.trim() ||
                dimensions?.salesChannelCode?.trim()
            ) {
                const message =
                    error instanceof Error
                        ? error.message
                        : `No G/L account could be resolved for SD ${transactionType} (${side}).`
                throw new BadRequestException(message)
            }
            if (fallbackAccountId) return fallbackAccountId
            const defaults = await loadCompanyGlDefaults(this.prisma, companyId)
            const companyFallback = companyDefaultForSdRole(
                defaults,
                transactionType as
                    | 'ACCOUNTS_RECEIVABLE'
                    | 'SALES_REVENUE'
                    | 'OUTPUT_TAX'
                    | 'PAYMENT_CLEARING',
            )
            if (companyFallback) return companyFallback
            const message =
                error instanceof Error
                    ? error.message
                    : `No G/L account could be resolved for SD ${transactionType} (${side}).`
            throw new BadRequestException(message)
        }
    }

    private async resolvePaymentClearingAccount(
        companyId: string,
        _chartId: string,
        methodCode: string,
        postingDate: Date,
        currency: string,
        cashFallbackId: string | null,
        branchId?: string | null,
    ): Promise<string> {
        try {
            const resolved = await this.treasuryPayment.resolvePaymentAccount({
                companyId,
                paymentMethodCode: methodCode,
                currencyCode: currency,
                postingDate,
                branchId,
                side: 'DEBIT',
            })
            return resolved.glAccountId
        } catch {
            if (isCashLikePaymentMethod(methodCode)) {
                try {
                    return await this.resolveRuleAccount(
                        companyId,
                        postingDate,
                        currency,
                        'CASH_ON_HAND',
                        'DEBIT',
                        cashFallbackId,
                    )
                } catch {
                    /* fall through */
                }
                if (cashFallbackId) return cashFallbackId
            }
            const txKey = ficoTransactionKeyForPaymentMethod(methodCode)
            return this.resolveRuleAccount(
                companyId,
                postingDate,
                currency,
                txKey,
                'DEBIT',
                null,
                { paymentMethodCode: methodCode.trim().toUpperCase() },
            )
        }
    }

    private async posSaleLines(
        payload: MmAccountingDispatchPayload,
    ): Promise<FlatLine[]> {
        const sale = payload as MmAccountingDispatchPayload & SdSalePayload
        const settings = await this.loadCompanyAccounts(payload.companyId)
        const postingDate = new Date(payload.postingDate)
        const currency = payload.currencyCode

        const order = await this.prisma.sdSalesOrder.findUnique({
            where: { id: sale.salesOrderId },
            select: {
                branchId: true,
                discountAmount: true,
                lines: {
                    select: {
                        quantity: true,
                        taxAmount: true,
                        lineTotal: true,
                        listUnitPrice: true,
                        discountAmount: true,
                        materialId: true,
                        material: {
                            select: {
                                materialCode: true,
                                valuationClassId: true,
                                materialType: { select: { code: true } },
                                materialCategory: {
                                    select: { code: true, name: true },
                                },
                            },
                        },
                    },
                },
            },
        })
        const totalVat =
            order?.lines.reduce(
                (sum, line) => sum.plus(line.taxAmount ?? 0),
                new Decimal(0),
            ) ?? new Decimal(sale.taxAmount ?? 0)
        const totalAmount = new Decimal(sale.totalAmount)
        const netRevenue = totalAmount.minus(totalVat)
        const lineDiscountTotal =
            order?.lines.reduce((sum, line) => {
                const perUnit = new Decimal(line.discountAmount ?? 0)
                if (perUnit.lte(0)) return sum
                return sum.plus(perUnit.mul(line.quantity ?? 1))
            }, new Decimal(0)) ?? new Decimal(0)
        const headerDiscount = new Decimal(order?.discountAmount ?? 0)
        const discountTotal = lineDiscountTotal.plus(headerDiscount)

        const lines: FlatLine[] = []
        const outstanding = new Decimal(sale.outstandingBalance ?? '0')
        const advanceApplied = new Decimal(
            (sale as SdSalePayload & { advanceAppliedAmount?: string })
                .advanceAppliedAmount ?? '0',
        )
        const advanceAllocations = (
            sale as SdSalePayload & {
                advanceAllocations?: Array<{
                    glAccountId: string
                    amount: string
                }>
            }
        ).advanceAllocations ?? []
        const tenderCtx = {
            companyId: payload.companyId,
            chartId: settings.chartOfAccountsId!,
            postingDate,
            currency,
            cashFallbackId: settings.defaultCashAccountId,
            branchId: sale.branchId ?? order?.branchId ?? null,
            label: `${sale.orderNumber} tender`,
        }
        const paidTenders = (sale.tenders ?? []).filter((t) =>
            isPaidTender(t.status, t.verificationStatus),
        )
        // A charge / fully unpaid sale is valid when the whole amount is
        // represented by AR. It must not be forced through a cash-tender path.
        const paidTenderTotal = paidTenders.reduce(
            (sum, tender) => sum.plus(new Decimal(tender.amount)),
            new Decimal(0),
        )
        if (
            totalAmount.gt(0) &&
            !paidTenderTotal.plus(outstanding).plus(advanceApplied).eq(totalAmount)
        ) {
            throw new BadRequestException(
                `POS sale ${sale.orderNumber} has incomplete settlement evidence; paid tenders, AR, and customer advances do not cover the sale total.`,
            )
        }
        for (const tender of paidTenders) {
            await this.pushTenderSettlementDebits(lines, tenderCtx, tender)
        }

        if (outstanding.gt(0)) {
            const arAccountId = await this.resolveRuleAccount(
                payload.companyId,
                postingDate,
                currency,
                'ACCOUNTS_RECEIVABLE',
                'DEBIT',
                settings.defaultReceivableAccountId,
            )
            lines.push({
                glAccountId: arAccountId,
                debit: outstanding,
                credit: new Decimal(0),
                description: `Accounts Receivable · ${sale.orderNumber}`,
            })
        }

        for (const allocation of advanceAllocations) {
            const amount = new Decimal(allocation.amount)
            if (amount.lte(0)) continue
            lines.push({
                glAccountId: allocation.glAccountId,
                debit: amount,
                credit: new Decimal(0),
                description: `Customer advance applied · ${sale.orderNumber}`,
            })
        }

        const salesDiscountAccountId =
            discountTotal.gt(0)
                ? await this.tryResolveRuleAccount(
                      payload.companyId,
                      postingDate,
                      currency,
                      'SALES_DISCOUNT',
                      'DEBIT',
                  )
                : null
        const postGrossWithContra =
            Boolean(salesDiscountAccountId) && discountTotal.gt(0)
        const revenueBase = postGrossWithContra
            ? netRevenue.plus(discountTotal)
            : netRevenue

        if (revenueBase.gt(0)) {
            const revenueCredits = await this.buildPosRevenueCreditLines({
                companyId: payload.companyId,
                postingDate,
                currency,
                orderNumber: sale.orderNumber,
                netRevenue: revenueBase,
                orderLines: order?.lines ?? [],
                defaultRevenueAccountId: settings.defaultSalesRevenueAccountId,
                useListPriceGross: postGrossWithContra,
            })
            lines.push(...revenueCredits)
        }

        if (postGrossWithContra && salesDiscountAccountId) {
            lines.push({
                glAccountId: salesDiscountAccountId,
                debit: discountTotal,
                credit: new Decimal(0),
                description: `Sales discount · ${sale.orderNumber}`,
            })
        }

        if (totalVat.gt(0)) {
            const taxAccountId = await this.resolveRuleAccount(
                payload.companyId,
                postingDate,
                currency,
                'OUTPUT_TAX',
                'CREDIT',
                settings.defaultTaxOutputAccountId,
            )
            lines.push({
                glAccountId: taxAccountId,
                debit: new Decimal(0),
                credit: totalVat,
                description: `Output tax · ${sale.orderNumber}`,
            })
        }

        this.assertBalanced(lines, sale.orderNumber)
        return lines
    }

    /**
     * External platform sale (Shopee, Lazada, …): Dr marketplace AR / Cr revenue (+ output tax).
     * No cash clearing — settlement is a separate event when the platform pays out.
     */
    private async extPlatformSaleLines(
        payload: MmAccountingDispatchPayload,
    ): Promise<FlatLine[]> {
        const data = payload as MmAccountingDispatchPayload & {
            transactionNumber: string
            totalAmount: string
            taxAmount?: string
            salesSourceCode?: string
            paymentEntitlementPolicy?: string
        }
        const settings = await this.loadCompanyAccounts(payload.companyId)
        const postingDate = new Date(payload.postingDate)
        const currency = payload.currencyCode
        const totalAmount = new Decimal(data.totalAmount)
        const taxAmount = new Decimal(data.taxAmount ?? '0')
        const netRevenue = Decimal.max(totalAmount.minus(taxAmount), new Decimal(0))
        const channelCode = data.salesSourceCode?.trim().toUpperCase() ?? 'EXT_PLATFORM'
        const paymentEntitlementPolicy =
            data.paymentEntitlementPolicy?.trim().toUpperCase() ??
            'UNCONDITIONAL_AT_REVENUE'
        if (!['UNCONDITIONAL_AT_REVENUE', 'CONDITIONAL'].includes(paymentEntitlementPolicy)) {
            throw new BadRequestException(
                `Unsupported marketplace payment entitlement policy ${paymentEntitlementPolicy}.`,
            )
        }
        const marketplaceReceivableAccountId = paymentEntitlementPolicy === 'CONDITIONAL'
            ? null
            : await this.resolveMarketplaceReceivableAccount(payload.documentId, payload.companyId, settings.chartOfAccountsId!)

        const lines = await this.prisma.sdExtPlatformTransactionLine.findMany({
            where: { transactionId: payload.documentId },
            select: {
                taxAmount: true,
                grossAmount: true,
                materialId: true,
                material: {
                    select: {
                        materialCode: true,
                        valuationClassId: true,
                        materialType: { select: { code: true } },
                        materialCategory: { select: { code: true, name: true } },
                    },
                },
            },
        })

        const flat: FlatLine[] = []
        if (totalAmount.gt(0)) {
            const receivableKey =
                paymentEntitlementPolicy === 'CONDITIONAL'
                    ? 'CONTRACT_ASSET'
                    : 'ACCOUNTS_RECEIVABLE'
            const arAccountId = paymentEntitlementPolicy === 'CONDITIONAL'
                ? await this.resolveRuleAccount(
                    payload.companyId,
                    postingDate,
                    currency,
                    receivableKey,
                    'DEBIT',
                    null,
                    { salesChannelCode: channelCode },
                )
                : marketplaceReceivableAccountId!
            flat.push({
                glAccountId: arAccountId,
                debit: totalAmount,
                credit: new Decimal(0),
                description: `${paymentEntitlementPolicy === 'CONDITIONAL' ? 'Marketplace contract asset' : 'Marketplace receivable'} · ${data.transactionNumber} (${channelCode})`,
            })
        }

        if (netRevenue.gt(0)) {
            const revenueCredits = await this.buildPosRevenueCreditLines({
                companyId: payload.companyId,
                postingDate,
                currency,
                orderNumber: data.transactionNumber,
                netRevenue,
                orderLines: lines.map((line) => ({
                    taxAmount: line.taxAmount,
                    lineTotal: line.grossAmount,
                    materialId: line.materialId,
                    material: line.material,
                })),
                defaultRevenueAccountId: settings.defaultSalesRevenueAccountId,
            })
            flat.push(...revenueCredits)
        }

        if (taxAmount.gt(0)) {
            const taxAccountId = await this.resolveRuleAccount(
                payload.companyId,
                postingDate,
                currency,
                'OUTPUT_TAX',
                'CREDIT',
                settings.defaultTaxOutputAccountId,
            )
            flat.push({
                glAccountId: taxAccountId,
                debit: new Decimal(0),
                credit: taxAmount,
                description: `Output tax · ${data.transactionNumber}`,
            })
        }

        this.assertBalanced(flat, data.transactionNumber)
        return flat
    }

    private async resolveMarketplaceReceivableAccount(
        transactionId: string,
        companyId: string,
        chartOfAccountsId: string,
    ): Promise<string> {
        const transaction = await this.prisma.sdExtPlatformTransaction.findUnique({
            where: { id: transactionId },
            select: {
                companyId: true,
                salesSource: { select: { code: true, name: true, counterpartyCustomerId: true } },
                shop: { select: { companyId: true, marketplaceCustomerId: true } },
            },
        })
        if (!transaction || transaction.companyId !== companyId) {
            throw new BadRequestException('Marketplace transaction is missing or belongs to another company.')
        }
        if (transaction.shop && transaction.shop.companyId !== companyId) {
            throw new BadRequestException('Connected shop company does not match the accounting event company.')
        }
        let customerId = transaction.shop?.marketplaceCustomerId ?? transaction.salesSource.counterpartyCustomerId
        if (!customerId) {
            const fallback = await this.prisma.sdCustomer.findFirst({
                where: { customerNumber: `MP-${transaction.salesSource.code}`, status: 'ACTIVE' },
                select: { id: true },
            })
            customerId = fallback?.id ?? null
        }
        if (!customerId) {
            throw new BadRequestException(
                `Marketplace accounting is not configured for ${transaction.salesSource.name} (${transaction.salesSource.code}). Select an active marketplace counterparty in the connected shop or sales source settings before posting revenue.`,
            )
        }
        const companyAccount = await this.prisma.ficoCustomerCompanyAccount.findUnique({
            where: { customerId_companyId: { customerId, companyId } },
            select: { status: true, postingBlocked: true, reconciliationAccountId: true },
        })
        if (!companyAccount || companyAccount.status !== 'ACTIVE' || companyAccount.postingBlocked || !companyAccount.reconciliationAccountId) {
            throw new BadRequestException('Marketplace counterparty needs an active, unblocked FICO customer company account and reconciliation account before revenue can post.')
        }
        const account = await this.prisma.ficoGlAccount.findFirst({
            where: {
                id: companyAccount.reconciliationAccountId,
                chartOfAccountsId,
                status: 'ACTIVE',
                accountType: 'ASSET',
                isPostingAccount: true,
                allowAutomaticPosting: true,
                isReconciliationAccount: true,
                reconciliationType: { in: ['AR', 'CUSTOMER'] },
                companyAssignments: { some: { companyId, postingEnabled: true } },
            },
            select: { id: true },
        })
        if (!account) {
            throw new BadRequestException('Marketplace customer reconciliation G/L is not active, posting-enabled, and assigned to the company chart.')
        }
        return account.id
    }

    /**
     * Commercial sales-return refund: Dr Revenue (+ output tax) / Cr Cash|AR.
     * Amounts are selling price from the refund — never MM valuation cost.
     */
    private async salesReturnRefundLines(
        payload: MmAccountingDispatchPayload,
    ): Promise<FlatLine[]> {
        const data = payload as MmAccountingDispatchPayload & {
            returnRequestId: string
            requestNumber: string
            refundNumber?: string
            totalAmount: string
            taxAmount?: string
            refundMethod?: string | null
            originalPaymentMethod?: string | null
            orderNumber?: string
        }
        const settings = await this.loadCompanyAccounts(payload.companyId)
        const postingDate = new Date(payload.postingDate)
        const currency = payload.currencyCode
        const totalAmount = new Decimal(data.totalAmount)
        const taxAmount = new Decimal(data.taxAmount ?? '0')
        if (totalAmount.lte(0)) {
            throw new BadRequestException(
                `Sales return refund ${data.requestNumber} has no commercial amount to post.`,
            )
        }
        const netRevenue = Decimal.max(totalAmount.minus(taxAmount), new Decimal(0))
        const ref = data.refundNumber ?? data.requestNumber
        const lines: FlatLine[] = []

        if (netRevenue.gt(0)) {
            const revenueAccountId = await this.resolveRuleAccount(
                payload.companyId,
                postingDate,
                currency,
                'SALES_REVENUE',
                'DEBIT',
                settings.defaultSalesRevenueAccountId,
            )
            lines.push({
                glAccountId: revenueAccountId,
                debit: netRevenue,
                credit: new Decimal(0),
                description: `Sales return revenue · ${ref}`,
            })
        }

        if (taxAmount.gt(0)) {
            const taxAccountId = await this.resolveRuleAccount(
                payload.companyId,
                postingDate,
                currency,
                'OUTPUT_TAX',
                'DEBIT',
                settings.defaultTaxOutputAccountId,
            )
            lines.push({
                glAccountId: taxAccountId,
                debit: taxAmount,
                credit: new Decimal(0),
                description: `Sales return output tax · ${ref}`,
            })
        }

        const settlementMethod = this.resolveRefundSettlementMethod(
            data.refundMethod,
            data.originalPaymentMethod,
        )
        if (settlementMethod === 'AR') {
            const arAccountId = await this.resolveRuleAccount(
                payload.companyId,
                postingDate,
                currency,
                'ACCOUNTS_RECEIVABLE',
                'CREDIT',
                settings.defaultReceivableAccountId,
            )
            lines.push({
                glAccountId: arAccountId,
                debit: new Decimal(0),
                credit: totalAmount,
                description: `Sales return AR credit · ${ref}`,
            })
        } else {
            const cashAccountId = await this.resolvePaymentClearingAccount(
                payload.companyId,
                settings.chartOfAccountsId!,
                settlementMethod,
                postingDate,
                currency,
                settings.defaultCashAccountId,
            )
            lines.push({
                glAccountId: cashAccountId,
                debit: new Decimal(0),
                credit: totalAmount,
                description: `Sales return ${settlementMethod} · ${ref}`,
            })
        }

        this.assertBalanced(lines, ref)
        return lines
    }

    private resolveRefundSettlementMethod(
        refundMethod?: string | null,
        originalPaymentMethod?: string | null,
    ): string {
        const refund = (refundMethod ?? '').toUpperCase()
        if (refund === 'CASH_REFUND') return 'CASH'
        if (refund === 'BANK_TRANSFER') return 'BANK_TRANSFER'
        if (refund === 'DIGITAL_WALLET') return 'DIGITAL_WALLET'
        if (refund === 'STORE_CREDIT') return 'AR'

        const original = (originalPaymentMethod ?? '').toUpperCase()
        if (!original) return 'CASH'
        if (
            original === 'COD' ||
            original.includes('CHARGE') ||
            original.includes('AR') ||
            original.includes('RECEIVABLE')
        ) {
            return 'AR'
        }
        if (original.includes('CASH')) return 'CASH'
        if (original.includes('BANK')) return 'BANK_TRANSFER'
        if (
            original.includes('WALLET') ||
            original.includes('GCASH') ||
            original.includes('QR')
        ) {
            return 'DIGITAL_WALLET'
        }
        return original
    }

    private async posCollectionLines(
        payload: MmAccountingDispatchPayload,
    ): Promise<FlatLine[]> {
        const data = payload as MmAccountingDispatchPayload & {
            collectionNumber: string
            orderNumber: string
            collectedAmount: string
            tenders?: Array<{
                method: string
                amount: string
                status?: string
                verificationStatus?: string
            }>
        }
        const settings = await this.loadCompanyAccounts(payload.companyId)
        const postingDate = new Date(payload.postingDate)
        const currency = payload.currencyCode
        const lines: FlatLine[] = []
        const collected = new Decimal(data.collectedAmount)
        const validTenders = (data.tenders ?? []).filter((tender) =>
            isPaidTender(tender.status, tender.verificationStatus),
        )
        const tenderTotal = validTenders.reduce(
            (sum, tender) => sum.plus(new Decimal(tender.amount)),
            new Decimal(0),
        )
        if (!tenderTotal.eq(collected)) {
            throw new BadRequestException(
                `POS collection ${data.collectionNumber} contains unverified or incomplete tenders; no AR clearing journal was posted.`,
            )
        }

        const tenderCtx = {
            companyId: payload.companyId,
            chartId: settings.chartOfAccountsId!,
            postingDate,
            currency,
            cashFallbackId: settings.defaultCashAccountId,
            label: `Collection ${data.collectionNumber}`,
        }
        for (const tender of validTenders) {
            await this.pushTenderSettlementDebits(lines, tenderCtx, tender)
        }

        if (collected.gt(0)) {
            const arAccountId = await this.resolveRuleAccount(
                payload.companyId,
                postingDate,
                currency,
                'ACCOUNTS_RECEIVABLE',
                'CREDIT',
                settings.defaultReceivableAccountId,
            )
            lines.push({
                glAccountId: arAccountId,
                debit: new Decimal(0),
                credit: collected,
                description: `AR collection · ${data.orderNumber}`,
            })
        }

        this.assertBalanced(lines, data.collectionNumber)
        return lines
    }

    private async sdInvoiceCollectionLines(
        payload: MmAccountingDispatchPayload,
    ): Promise<FlatLine[]> {
        const data = payload as MmAccountingDispatchPayload & {
            collectedAmount: string
            invoiceNumber: string
            salesOrderId: string
        }
        const settings = await this.loadCompanyAccounts(payload.companyId)
        const postingDate = new Date(payload.postingDate)
        const currency = payload.currencyCode
        const collected = new Decimal(data.collectedAmount)
        const lines: FlatLine[] = []

        const bankAccountId = await this.resolvePaymentClearingAccount(
            payload.companyId,
            settings.chartOfAccountsId!,
            'BANK_TRANSFER',
            postingDate,
            currency,
            settings.defaultCashAccountId,
        )
        lines.push({
            glAccountId: bankAccountId,
            debit: collected,
            credit: new Decimal(0),
            description: `Invoice settlement · ${data.invoiceNumber}`,
        })

        const arAccountId = await this.resolveRuleAccount(
            payload.companyId,
            postingDate,
            currency,
            'ACCOUNTS_RECEIVABLE',
            'CREDIT',
            settings.defaultReceivableAccountId,
        )
        lines.push({
            glAccountId: arAccountId,
            debit: new Decimal(0),
            credit: collected,
            description: `AR cleared · ${data.invoiceNumber}`,
        })

        this.assertBalanced(lines, data.invoiceNumber)
        return lines
    }

    private async posSaleRefundLines(
        payload: MmAccountingDispatchPayload,
    ): Promise<FlatLine[]> {
        const data = payload as MmAccountingDispatchPayload & SdSalePayload & {
            refundNumber?: string
            tenders?: Array<{ method: string; amount: string }>
        }
        const settings = await this.loadCompanyAccounts(payload.companyId)
        const postingDate = new Date(payload.postingDate)
        const currency = payload.currencyCode
        const refundTotal = new Decimal(data.totalAmount)
        const order = await this.prisma.sdSalesOrder.findUnique({
            where: { id: data.salesOrderId },
            select: {
                totalAmount: true,
                lines: { select: { taxAmount: true } },
            },
        })
        const orderVat =
            order?.lines.reduce(
                (sum, line) => sum.plus(line.taxAmount ?? 0),
                new Decimal(0),
            ) ?? new Decimal(data.taxAmount ?? 0)
        const orderTotal = new Decimal(order?.totalAmount ?? refundTotal)
        const ratio = orderTotal.gt(0) ? refundTotal.div(orderTotal) : new Decimal(1)
        const refundVat = orderVat.mul(ratio).toDecimalPlaces(4)
        const netRefund = refundTotal.minus(refundVat)
        const lines: FlatLine[] = []

        for (const tender of data.tenders ?? []) {
            const amount = new Decimal(tender.amount)
            if (amount.lte(0)) continue
            const glAccountId = await this.resolvePaymentClearingAccount(
                payload.companyId,
                settings.chartOfAccountsId!,
                tender.method,
                postingDate,
                currency,
                settings.defaultCashAccountId,
            )
            lines.push({
                glAccountId,
                debit: new Decimal(0),
                credit: amount,
                description: `Refund ${tender.method} · ${data.orderNumber}`,
            })
        }

        if (netRefund.gt(0)) {
            const revenueAccountId = await this.resolveRuleAccount(
                payload.companyId,
                postingDate,
                currency,
                'SALES_REVENUE',
                'DEBIT',
                settings.defaultSalesRevenueAccountId,
            )
            lines.push({
                glAccountId: revenueAccountId,
                debit: netRefund,
                credit: new Decimal(0),
                description: `Sales return · ${data.orderNumber}`,
            })
        }

        if (refundVat.gt(0)) {
            const taxAccountId = await this.resolveRuleAccount(
                payload.companyId,
                postingDate,
                currency,
                'OUTPUT_TAX',
                'DEBIT',
                settings.defaultTaxOutputAccountId,
            )
            lines.push({
                glAccountId: taxAccountId,
                debit: refundVat,
                credit: new Decimal(0),
                description: `Output tax reversal · ${data.orderNumber}`,
            })
        }

        this.assertBalanced(lines, data.refundNumber ?? data.orderNumber)
        return lines
    }

    private async posCustomerDepositLines(
        payload: MmAccountingDispatchPayload,
    ): Promise<FlatLine[]> {
        const data = payload as MmAccountingDispatchPayload & {
            depositAmount: string
            reference: string
            customerId: string
            tenders?: Array<{ method: string; amount: string }>
        }
        const settings = await this.loadCompanyAccounts(payload.companyId)
        const postingDate = new Date(payload.postingDate)
        const currency = payload.currencyCode
        const deposit = new Decimal(data.depositAmount)
        const lines: FlatLine[] = []
        const tenderCtx = {
            companyId: payload.companyId,
            chartId: settings.chartOfAccountsId!,
            postingDate,
            currency,
            cashFallbackId: settings.defaultCashAccountId,
            label: `Deposit ${data.reference}`,
        }
        for (const tender of data.tenders ?? []) {
            await this.pushTenderSettlementDebits(lines, tenderCtx, tender)
        }
        const advanceAccountId = await this.resolveRuleAccount(
            payload.companyId,
            postingDate,
            currency,
            'CUSTOMER_ADVANCE',
            'CREDIT',
            null,
        )
        lines.push({
            glAccountId: advanceAccountId,
            debit: new Decimal(0),
            credit: deposit,
            description: `Customer advance · ${data.reference}`,
        })
        this.assertBalanced(lines, data.reference)
        return lines
    }

    private async sdSalesReturnCreditMemoLines(
        payload: MmAccountingDispatchPayload,
    ): Promise<FlatLine[]> {
        const data = payload as MmAccountingDispatchPayload & {
            creditAmount: string
            returnNumber: string
        }
        const settings = await this.loadCompanyAccounts(payload.companyId)
        const postingDate = new Date(payload.postingDate)
        const currency = payload.currencyCode
        const amount = new Decimal(data.creditAmount)
        const salesReturnAccountId = await this.resolveRuleAccount(
            payload.companyId,
            postingDate,
            currency,
            'SALES_RETURN',
            'DEBIT',
            null,
        )
        const arAccountId = await this.resolveRuleAccount(
            payload.companyId,
            postingDate,
            currency,
            'ACCOUNTS_RECEIVABLE',
            'CREDIT',
            settings.defaultReceivableAccountId,
        )
        const lines: FlatLine[] = [
            {
                glAccountId: salesReturnAccountId,
                debit: amount,
                credit: new Decimal(0),
                description: `Sales return · ${data.returnNumber}`,
            },
            {
                glAccountId: arAccountId,
                debit: new Decimal(0),
                credit: amount,
                description: `Customer credit · ${data.returnNumber}`,
            },
        ]
        this.assertBalanced(lines, data.returnNumber)
        return lines
    }

    private async buildPosRevenueCreditLines(input: {
        companyId: string
        postingDate: Date
        currency: string
        orderNumber: string
        netRevenue: Decimal
        orderLines: Array<{
            quantity?: Decimal | null
            taxAmount: Decimal | null
            lineTotal: Decimal | null
            listUnitPrice?: Decimal | null
            discountAmount?: Decimal | null
            materialId: string | null
            material: {
                materialCode: string | null
                valuationClassId: string | null
                materialType: { code: string } | null
                materialCategory: { code: string; name: string } | null
            } | null
        }>
        defaultRevenueAccountId: string | null
        /** When true, allocate revenue from list price (gross before discount). */
        useListPriceGross?: boolean
    }): Promise<FlatLine[]> {
        const buckets = new Map<
            string,
            { material: SalesRevenueMaterialContext; amount: Decimal }
        >()
        if (input.orderLines.length) {
            for (const line of input.orderLines) {
                const qty = new Decimal(line.quantity ?? 1)
                const discountedGross = new Decimal(line.lineTotal ?? 0)
                const listGross =
                    line.listUnitPrice != null
                        ? new Decimal(line.listUnitPrice).mul(qty)
                        : discountedGross.plus(
                              new Decimal(line.discountAmount ?? 0).mul(qty),
                          )
                const lineGross = input.useListPriceGross
                    ? listGross
                    : discountedGross
                const lineTax = new Decimal(line.taxAmount ?? 0)
                const lineNet = Decimal.max(
                    lineGross.minus(lineTax),
                    new Decimal(0),
                )
                if (lineNet.lte(0)) continue
                const material: SalesRevenueMaterialContext = {
                    materialId: line.materialId,
                    materialCode: line.material?.materialCode ?? null,
                    valuationClassId: line.material?.valuationClassId ?? null,
                    materialTypeCode: line.material?.materialType?.code ?? null,
                    materialCategoryCode:
                        line.material?.materialCategory?.code ?? null,
                    materialCategoryName:
                        line.material?.materialCategory?.name ?? null,
                }
                const key = salesRevenueBucketKey(material)
                const prev = buckets.get(key) ?? { material, amount: new Decimal(0) }
                prev.amount = prev.amount.plus(lineNet)
                buckets.set(key, prev)
            }
        } else {
            buckets.set('|||', {
                material: {
                    materialId: null,
                    materialCode: null,
                    valuationClassId: null,
                    materialTypeCode: null,
                    materialCategoryCode: null,
                    materialCategoryName: null,
                },
                amount: input.netRevenue,
            })
        }

        const lines: FlatLine[] = []
        let allocated = new Decimal(0)
        for (const bucket of buckets.values()) {
            const revenueAccountId =
                await this.salesRevenueResolution.resolveSalesRevenueGlAccountId({
                    companyId: input.companyId,
                    postingDate: input.postingDate,
                    currency: input.currency,
                    material: bucket.material,
                    defaultRevenueAccountId: input.defaultRevenueAccountId,
                })
            lines.push({
                glAccountId: revenueAccountId,
                debit: new Decimal(0),
                credit: bucket.amount,
                description: `Sales Revenue · ${input.orderNumber}`,
            })
            allocated = allocated.plus(bucket.amount)
        }

        const remainder = input.netRevenue.minus(allocated)
        if (remainder.abs().gt(new Decimal('0.0001'))) {
            const revenueAccountId = await this.resolveRuleAccount(
                input.companyId,
                input.postingDate,
                input.currency,
                'SALES_REVENUE',
                'CREDIT',
                input.defaultRevenueAccountId,
            )
            lines.push({
                glAccountId: revenueAccountId,
                debit: new Decimal(0),
                credit: remainder,
                description: `Sales Revenue · ${input.orderNumber}`,
            })
        }
        return lines
    }

    /**
     * Builds only the payment/receivable reclassification delta for an
     * authorized POS payment correction. Revenue, tax, inventory and COGS are
     * deliberately absent: the posted sale remains the source of those facts.
     */
    async resolvePosPaymentCorrectionLines(input: {
        companyId: string
        postingDate: Date
        currencyCode: string
        branchId?: string | null
        reference: string
        beforeTenders: Array<{
            method: string
            amount: string | number
            status?: string
            verificationStatus?: string
        }>
        beforeOutstanding: string | number
        afterTenders: Array<{ method: string; amount: string | number }>
        afterOutstanding: string | number
    }): Promise<FlatLine[]> {
        const settings = await this.loadCompanyAccounts(input.companyId)
        const debitDelta = new Map<string, Decimal>()
        const receivableAccounts = new Set<string>()
        const addDelta = (accountId: string, value: Decimal) => {
            const next = (debitDelta.get(accountId) ?? new Decimal(0)).plus(value)
            if (next.isZero()) debitDelta.delete(accountId)
            else debitDelta.set(accountId, next.toDecimalPlaces(4))
        }

        const addTender = async (
            tender: { method: string; amount: string | number },
            multiplier: Decimal,
        ) => {
            const gross = new Decimal(tender.amount)
            if (gross.lte(0)) return
            const { net, fee } = await this.merchantFeeParts(
                tender.method,
                gross,
            )
            const accountId = await this.resolvePaymentClearingAccount(
                input.companyId,
                settings.chartOfAccountsId ?? '',
                tender.method,
                input.postingDate,
                input.currencyCode,
                settings.defaultCashAccountId,
                input.branchId,
            )
            addDelta(accountId, net.mul(multiplier))
            if (fee.gt(0)) {
                const feeAccountId = await this.resolveRuleAccount(
                    input.companyId,
                    input.postingDate,
                    input.currencyCode,
                    'BANK_CHARGES',
                    'DEBIT',
                    null,
                )
                addDelta(feeAccountId, fee.mul(multiplier))
            }
        }

        // A debit delta is the new effective debit less the old effective
        // debit. A negative result becomes a credit below.
        for (const tender of input.beforeTenders) {
            if (
                isPaidTender(tender.status, tender.verificationStatus)
            ) {
                await addTender(tender, new Decimal(-1))
            }
        }
        for (const tender of input.afterTenders) {
            await addTender(tender, new Decimal(1))
        }

        const beforeOutstanding = new Decimal(input.beforeOutstanding)
        const afterOutstanding = new Decimal(input.afterOutstanding)
        if (beforeOutstanding.gt(0)) {
            const accountId = await this.resolveRuleAccount(
                input.companyId,
                input.postingDate,
                input.currencyCode,
                'ACCOUNTS_RECEIVABLE',
                'DEBIT',
                settings.defaultReceivableAccountId,
            )
            receivableAccounts.add(accountId)
            addDelta(accountId, beforeOutstanding.neg())
        }
        if (afterOutstanding.gt(0)) {
            const accountId = await this.resolveRuleAccount(
                input.companyId,
                input.postingDate,
                input.currencyCode,
                'ACCOUNTS_RECEIVABLE',
                'DEBIT',
                settings.defaultReceivableAccountId,
            )
            receivableAccounts.add(accountId)
            addDelta(accountId, afterOutstanding)
        }

        const lines: FlatLine[] = []
        for (const [glAccountId, delta] of debitDelta) {
            if (delta.gt(0)) {
                lines.push({
                    glAccountId,
                    debit: delta,
                    credit: new Decimal(0),
                    description: receivableAccounts.has(glAccountId)
                        ? `POS payment correction · ACCOUNTS_RECEIVABLE · ${input.reference}`
                        : `POS payment correction · ${input.reference}`,
                })
            } else if (delta.lt(0)) {
                lines.push({
                    glAccountId,
                    debit: new Decimal(0),
                    credit: delta.abs(),
                    description: receivableAccounts.has(glAccountId)
                        ? `POS payment correction · ACCOUNTS_RECEIVABLE · ${input.reference}`
                        : `POS payment correction · ${input.reference}`,
                })
            }
        }

        this.assertBalanced(lines, input.reference)
        return lines
    }

    private assertBalanced(lines: FlatLine[], reference: string) {
        const debit = lines.reduce((s, l) => s.plus(l.debit), new Decimal(0))
        const credit = lines.reduce((s, l) => s.plus(l.credit), new Decimal(0))
        if (!debit.eq(credit)) {
            throw new BadRequestException(
                `Unbalanced SD journal for ${reference}: debit ${debit} ≠ credit ${credit}.`,
            )
        }
        if (lines.length < 2) {
            throw new BadRequestException(
                `SD journal for ${reference} requires at least two lines.`,
            )
        }
    }
}
