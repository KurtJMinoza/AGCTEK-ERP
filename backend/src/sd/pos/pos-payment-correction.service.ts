import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import type { AuthRequestUser } from '../../auth/auth.decorator'
import { PrismaService } from '../../prisma/prisma.service'
import { FicoAccountsReceivableService } from '../../fico/fico-accounts-receivable.service'
import { FicoJournalService } from '../../fico/fico-journal.service'
import { FicoSdPostingService } from '../../fico/fico-sd-posting.service'
import { PosPaymentMethodService } from './pos-payment-method.service'
import {
    allocateTenders,
    setDynamicMethodCodes,
} from './pos-tender'
import type { PosTenderInput } from './pos-tender'

const EPSILON = 0.005
const INVALID_PAYMENT_STATUSES = new Set(['CANCELLED', 'REFUNDED', 'CORRECTED'])

export type PosPaymentCorrectionStatus =
    | 'UNPAID'
    | 'PARTIALLY_PAID'
    | 'PAID'

export type PosPaymentCorrectionInput = {
    targetPaymentStatus: PosPaymentCorrectionStatus
    reason: string
    tenders?: PosTenderInput[]
    posSessionId?: string | null
    idempotencyKey: string
}

type PreparedCorrection = {
    order: {
        id: string
        companyId: string
        customerId: string
        orderNumber: string
        receiptNumber: string | null
        branchId: string | null
        posSessionId: string | null
        currency: string
        totalAmount: Prisma.Decimal | null
        outstandingBalance: Prisma.Decimal | null
        dueDate: Date | null
        paymentStatus: string | null
        paymentReceived: Prisma.Decimal | null
        changeAmount: Prisma.Decimal | null
        paymentMethod: string | null
        paymentReference: string | null
        paymentProvider: string | null
        payments: Array<{
            id: string
            customerId: string
            paymentMethod: string
            amount: Prisma.Decimal
            tenderAmount: Prisma.Decimal
            changeAmount: Prisma.Decimal
            status: string
            verificationStatus: string
            referenceNumber: string | null
            paymentProvider: string | null
            bankName: string | null
            transactionDate: Date | null
            employeeNumber: string | null
            payrollReference: string | null
            collectedBy: string | null
            posSessionId: string | null
            collectionId: string | null
            createdBy: string | null
            isDemo: boolean
            paidAt: Date | null
        }>
    }
    beforeStatus: PosPaymentCorrectionStatus
    afterStatus: PosPaymentCorrectionStatus
    beforePaid: number
    afterPaid: number
    beforeOutstanding: number
    afterOutstanding: number
    beforeTenders: Array<{
        method: string
        amount: string
        status: string
        verificationStatus: string
    }>
    afterTenders: Array<{
        method: string
        amount: number
        tenderAmount: number
        changeAmount: number
        referenceNumber: string | null
        provider: string | null
        bankName: string | null
        transactionDate: Date | null
        employeeNumber: string | null
        employeeName: string | null
        payrollReference: string | null
        verificationStatus: string
        status: string
        paidAt: Date | null
    }>
    originalPayments: PreparedCorrection['order']['payments']
    lines: Array<{
        glAccountId: string
        debit: Prisma.Decimal
        credit: Prisma.Decimal
        description: string
    }>
    requiresApproval: boolean
}

function round2(value: number) {
    return Math.round((value + Number.EPSILON) * 100) / 100
}

function isCaptured(payment: {
    status?: string
    verificationStatus?: string
}) {
    const status = (payment.status ?? '').trim().toUpperCase()
    const verification = (payment.verificationStatus ?? '').trim().toUpperCase()
    return (
        ['PAID', 'AUTHORIZED', 'COMPLETED', 'SETTLED'].includes(status) &&
        (!verification || verification === 'VERIFIED')
    )
}

function normalizeStatus(value: string | null | undefined): PosPaymentCorrectionStatus {
    const normalized = (value ?? '').trim().toUpperCase().replace(/\s+/g, '_')
    if (normalized === 'PAID') return 'PAID'
    if (normalized === 'PARTIALLY_PAID' || normalized === 'PARTIAL') {
        return 'PARTIALLY_PAID'
    }
    return 'UNPAID'
}

function approvalRole(role: string | undefined) {
    return ['admin', 'super_admin'].includes((role ?? '').trim().toLowerCase())
}

@Injectable()
export class PosPaymentCorrectionService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly paymentMethods: PosPaymentMethodService,
        private readonly ficoPosting: FicoSdPostingService,
        private readonly journal: FicoJournalService,
        private readonly accountsReceivable: FicoAccountsReceivableService,
    ) {}

    async preview(
        orderId: string,
        input: PosPaymentCorrectionInput,
        actor?: AuthRequestUser,
    ) {
        const prepared = await this.prepare(orderId, input, actor)
        return this.presentPreview(prepared)
    }

    async apply(
        orderId: string,
        input: PosPaymentCorrectionInput,
        actor?: AuthRequestUser,
    ) {
        const key = input.idempotencyKey?.trim()
        if (!key) throw new BadRequestException('An idempotency key is required.')

        const existing = await this.prisma.sdPosPaymentCorrection.findUnique({
            where: { idempotencyKey: key },
        })
        if (existing) {
            if (existing.salesOrderId !== orderId) {
                throw new ConflictException(
                    'The idempotency key is already used for another POS sale.',
                )
            }
            if (existing.status === 'POSTED') {
                return this.result(existing)
            }
            throw new ConflictException(
                'This payment correction is already being processed or has failed. Retry with a new idempotency key after review.',
            )
        }

        const reason = input.reason?.trim()
        if (!reason) throw new BadRequestException('A correction reason is required.')
        if (reason.length > 500) {
            throw new BadRequestException('The correction reason is too long.')
        }

        let prepared: PreparedCorrection
        try {
            prepared = await this.prepare(orderId, input, actor)
        } catch (error) {
            throw error
        }

        if (prepared.requiresApproval && !approvalRole(actor?.role)) {
            throw new ForbiddenException(
                'A financial payment correction requires approval by an administrator.',
            )
        }

        const correction = await this.prisma.sdPosPaymentCorrection.create({
            data: {
                companyId: prepared.order.companyId,
                salesOrderId: orderId,
                idempotencyKey: key,
                correctionReason: reason,
                status: 'PROCESSING',
                requiresApproval: prepared.requiresApproval,
                approvalStatus: prepared.requiresApproval ? 'APPROVED' : 'NOT_REQUIRED',
                requestedBy: actor?.id ?? null,
                approvedBy: prepared.requiresApproval ? actor?.id ?? null : null,
                approvedAt: prepared.requiresApproval ? new Date() : null,
                beforePaymentStatus: prepared.beforeStatus,
                afterPaymentStatus: prepared.afterStatus,
                beforePaidAmount: new Decimal(prepared.beforePaid),
                afterPaidAmount: new Decimal(prepared.afterPaid),
                beforeOutstanding: new Decimal(prepared.beforeOutstanding),
                afterOutstanding: new Decimal(prepared.afterOutstanding),
                originalPaymentIds: prepared.originalPayments.map((p) => p.id),
                replacementPaymentIds: [],
                beforeSnapshot: this.snapshot(prepared, 'before'),
                afterSnapshot: this.snapshot(prepared, 'after'),
            },
        })

        try {
            const postingDate = new Date()
            const journalResult = await this.journal.postAutomaticJournal({
                companyId: prepared.order.companyId,
                documentType: 'POS_PAYMENT_CORRECTION',
                documentDate: postingDate,
                postingDate,
                currencyCode: prepared.order.currency || 'PHP',
                sourceModule: 'SD',
                sourceDocumentType: 'POS_PAYMENT_CORRECTION',
                sourceDocumentId: correction.id,
                customerId: prepared.afterOutstanding > EPSILON
                    ? prepared.order.customerId
                    : null,
                idempotencyKey: `pos-payment-correction:${correction.id}`,
                sourcePostingKey: `pos-payment-correction:${correction.id}`,
                description: `POS payment correction · ${prepared.order.orderNumber}`,
                lines: prepared.lines,
                metadata: {
                    correctionId: correction.id,
                    salesOrderId: orderId,
                    reason,
                    beforePaymentStatus: prepared.beforeStatus,
                    afterPaymentStatus: prepared.afterStatus,
                    correctionPosSessionId: input.posSessionId ?? null,
                },
                subledgerPosting: 'AR',
                postImmediately: true,
                postingSource: 'AUTOMATIC',
                actorUserId: actor?.id ?? null,
                afterPersist: async (tx, journal) => {
                    const originalIds = prepared.originalPayments.map((p) => p.id)
                    const [lock] = await tx.$queryRaw<Array<{ locked: boolean }>>`
                        SELECT pg_try_advisory_xact_lock(hashtextextended(${orderId}, 0)) AS locked
                    `
                    if (!lock?.locked) {
                        throw new ConflictException(
                            'Another payment correction is being applied to this sale. Retry after it completes.',
                        )
                    }
                    const lockedPayments = await tx.sdSalesOrderPayment.findMany({
                        where: {
                            salesOrderId: orderId,
                            status: { notIn: ['Cancelled', 'Refunded', 'Corrected'] },
                        },
                        select: { id: true },
                        orderBy: { id: 'asc' },
                    })
                    const expectedIds = [...originalIds].sort()
                    const actualIds = lockedPayments.map((payment) => payment.id)
                    if (JSON.stringify(actualIds) !== JSON.stringify(expectedIds)) {
                        throw new ConflictException(
                            'The POS payment state changed while this correction was being prepared. Preview it again before applying.',
                        )
                    }
                    const lockedOrder = await tx.sdSalesOrder.findUnique({
                        where: { id: orderId },
                        select: { outstandingBalance: true, paymentStatus: true },
                    })
                    if (
                        !lockedOrder ||
                        Math.abs(Number(lockedOrder.outstandingBalance ?? 0) - prepared.beforeOutstanding) > EPSILON ||
                        normalizeStatus(lockedOrder.paymentStatus) !== prepared.beforeStatus
                    ) {
                        throw new ConflictException(
                            'The POS payment state changed while this correction was being prepared. Preview it again before applying.',
                        )
                    }
                    await tx.sdSalesOrderPayment.updateMany({
                        where: {
                            id: { in: originalIds },
                            status: { notIn: ['Cancelled', 'Refunded', 'Corrected'] },
                        },
                        data: { status: 'Corrected', correctionId: correction.id },
                    })

                    const replacementIds: string[] = []
                    for (const [index, tender] of prepared.afterTenders.entries()) {
                        const historicalPaidAt = prepared.originalPayments.find(
                            (payment) => isCaptured(payment),
                        )?.paidAt
                        const payment = await tx.sdSalesOrderPayment.create({
                            data: {
                                companyId: prepared.order.companyId,
                                salesOrderId: orderId,
                                customerId: prepared.order.customerId,
                                paymentMethod: tender.method,
                                paymentProvider: tender.provider,
                                amount: new Decimal(tender.amount),
                                tenderAmount: new Decimal(tender.tenderAmount),
                                changeAmount: new Decimal(tender.changeAmount),
                                currency: prepared.order.currency || 'PHP',
                                status: tender.status,
                                verificationStatus: tender.verificationStatus,
                                referenceNumber: tender.referenceNumber,
                                // Money belongs to the original register shift.
                                // The correcting shift is audit context only.
                                posSessionId: prepared.order.posSessionId ?? null,
                                idempotencyKey: `pos-payment-correction:${correction.id}:${index}`,
                                bankName: tender.bankName,
                                transactionDate: tender.transactionDate,
                                employeeNumber: tender.employeeNumber,
                                payrollReference: tender.payrollReference,
                                collectedBy: actor?.id ?? null,
                                isDemo: false,
                                paidAt: historicalPaidAt ?? tender.paidAt,
                                createdBy: actor?.id ?? null,
                                correctionId: correction.id,
                            },
                        })
                        replacementIds.push(payment.id)
                    }

                    const paymentMethod =
                        prepared.afterTenders.length === 0
                            ? null
                            : prepared.afterTenders.length === 1
                              ? prepared.afterTenders[0].method
                              : 'SPLIT'
                    await tx.sdSalesOrder.update({
                        where: { id: orderId },
                        data: {
                            paymentReceived: new Decimal(prepared.afterTenders.reduce((s, t) => s + t.tenderAmount, 0)),
                            changeAmount: new Decimal(prepared.afterTenders.reduce((s, t) => s + t.changeAmount, 0)),
                            paymentMethod,
                            paymentStatus: this.displayStatus(prepared.afterStatus),
                            paymentReference: prepared.afterTenders.map((t) => t.referenceNumber).filter(Boolean).join(', ') || null,
                            paymentProvider: prepared.afterTenders.map((t) => t.provider).filter(Boolean).join(', ') || null,
                            outstandingBalance: new Decimal(prepared.afterOutstanding),
                        },
                    })

                    const receivable = await tx.sdPosReceivable.findUnique({
                        where: { salesOrderId: orderId },
                        select: { id: true, originalAmount: true },
                    })
                    if (prepared.afterOutstanding > EPSILON) {
                        const dueDate = prepared.order.dueDate ?? new Date(Date.now() + 7 * 86_400_000)
                        await tx.sdPosReceivable.upsert({
                            where: { salesOrderId: orderId },
                            create: {
                                companyId: prepared.order.companyId,
                                salesOrderId: orderId,
                                customerId: prepared.order.customerId,
                                originalAmount: new Decimal(prepared.afterOutstanding),
                                paidAmount: new Decimal(0),
                                pendingAmount: new Decimal(0),
                                balance: new Decimal(prepared.afterOutstanding),
                                status: 'OPEN',
                                dueDate,
                            },
                            update: {
                                customerId: prepared.order.customerId,
                                originalAmount: new Decimal(prepared.afterOutstanding),
                                paidAmount: new Decimal(0),
                                pendingAmount: new Decimal(0),
                                balance: new Decimal(prepared.afterOutstanding),
                                status: 'OPEN',
                                dueDate,
                            },
                        })
                    } else if (receivable) {
                        await tx.sdPosReceivable.update({
                            where: { id: receivable.id },
                            data: {
                                paidAmount: receivable.originalAmount,
                                pendingAmount: new Decimal(0),
                                balance: new Decimal(0),
                                status: 'SETTLED',
                            },
                        })
                    }

                    const currentReceivable = await tx.sdPosReceivable.findUnique({
                        where: { salesOrderId: orderId },
                        select: { id: true },
                    })
                    const receivableLine = prepared.lines.find(
                        (line) => line.description.includes('ACCOUNTS_RECEIVABLE'),
                    )
                    await this.accountsReceivable.syncPosPaymentCorrectionInTransaction(tx, {
                        companyId: prepared.order.companyId,
                        salesOrderId: orderId,
                        correctionId: correction.id,
                        journalEntryId: journal.id,
                        newOutstanding: prepared.afterOutstanding,
                        currencyCode: prepared.order.currency || 'PHP',
                        postingDate,
                        dueDate: prepared.order.dueDate,
                        sourcePosReceivableId: currentReceivable?.id ?? null,
                        actorId: actor?.id ?? null,
                        receivableAccountId: receivableLine?.glAccountId ?? null,
                    })

                    await tx.sdPosPaymentCorrection.update({
                        where: { id: correction.id },
                        data: {
                            status: 'POSTED',
                            appliedAt: new Date(),
                            adjustmentJournalId: journal.id,
                            replacementPaymentIds: replacementIds,
                        },
                    })
                    await tx.ficoAccountingAuditLog.create({
                        data: {
                            companyId: prepared.order.companyId,
                            actorId: actor?.id ?? null,
                            action: 'SD_POS_PAYMENT_CORRECTION',
                            entityType: 'SdSalesOrder',
                            entityId: orderId,
                            previousValues: this.snapshot(prepared, 'before'),
                            newValues: this.snapshot(prepared, 'after'),
                            reason,
                            metadata: {
                                correctionId: correction.id,
                                journalEntryId: journal.id,
                                originalPaymentIds: originalIds,
                                replacementPaymentIds: replacementIds,
                                correctionPosSessionId: input.posSessionId ?? null,
                            },
                        },
                    })
                },
            })

            if (journalResult.duplicate) {
                const posted = await this.prisma.sdPosPaymentCorrection.findUnique({
                    where: { id: correction.id },
                })
                if (posted?.status === 'POSTED') return this.result(posted)
                throw new ConflictException(
                    'The correction journal already exists but its operational update is incomplete; reconcile before retrying.',
                )
            }
            const posted = await this.prisma.sdPosPaymentCorrection.findUniqueOrThrow({
                where: { id: correction.id },
            })
            return this.result(posted)
        } catch (error) {
            await this.prisma.sdPosPaymentCorrection.updateMany({
                where: { id: correction.id, status: 'PROCESSING' },
                data: {
                    status: 'FAILED',
                    failureReason: error instanceof Error ? error.message.slice(0, 2000) : String(error).slice(0, 2000),
                },
            })
            throw error
        }
    }

    private async prepare(
        orderId: string,
        input: PosPaymentCorrectionInput,
        actor?: AuthRequestUser,
    ): Promise<PreparedCorrection> {
        const order = await this.prisma.sdSalesOrder.findFirst({
            where: { id: orderId, channel: 'POS' },
            include: { payments: true },
        })
        if (!order) throw new NotFoundException('POS sale not found.')
        if (order.status !== 'COMPLETED') {
            throw new ConflictException('Only completed POS sales can be corrected.')
        }
        if (!order.companyId) {
            throw new ConflictException(
                'The POS sale has no company scope for accounting correction.',
            )
        }

        const journal = await this.prisma.ficoJournalEntry.findUnique({
            where: { idempotencyKey: `pos-revenue:${order.id}` },
            select: { id: true, status: true },
        })
        if (!journal || journal.status !== 'POSTED') {
            throw new ConflictException(
                'The POS sale must have a posted accounting journal before its payment can be corrected.',
            )
        }

        const total = round2(Number(order.totalAmount ?? 0))
        if (!Number.isFinite(total) || total <= 0) {
            throw new BadRequestException('The POS sale has no positive total to correct.')
        }
        const beforeOutstanding = round2(Number(order.outstandingBalance ?? 0))
        const beforePaid = round2(total - beforeOutstanding)
        if (beforeOutstanding < -EPSILON || beforeOutstanding > total + EPSILON) {
            throw new ConflictException('The POS payment balance is inconsistent with the sale total.')
        }

        const originalPayments = order.payments.filter(
            (payment) => !INVALID_PAYMENT_STATUSES.has(payment.status.toUpperCase()),
        )
        const beforeTenders = originalPayments
            .filter((payment) => isCaptured(payment))
            .map((payment) => ({
                method: payment.paymentMethod,
                amount: payment.amount.toString(),
                status: payment.status,
                verificationStatus: payment.verificationStatus,
            }))

        const beforeStatus = normalizeStatus(order.paymentStatus)
        const afterStatus = input.targetPaymentStatus
        const methods = await this.paymentMethods.list(true)
        setDynamicMethodCodes(methods.map((method) => method.code))

        const rawTenders = input.tenders ?? []
        if (afterStatus === 'UNPAID' && rawTenders.length) {
            throw new BadRequestException('An unpaid correction cannot include payment tenders.')
        }
        if (afterStatus !== 'UNPAID' && !rawTenders.length) {
            throw new BadRequestException('Record the actual payment tender(s) for this correction.')
        }

        const enrichedInputs = rawTenders.map((tender) => ({
            ...tender,
            // The authorized correction actor is the verifier for gateway
            // evidence supplied in this correction request.
            verifiedBy: tender.verifiedBy ?? actor?.id ?? null,
        }))
        const requestedPaid = round2(
            enrichedInputs.reduce((sum, tender) => sum + Number(tender.amount), 0),
        )
        if (afterStatus === 'PAID' && Math.abs(requestedPaid - total) > EPSILON) {
            throw new BadRequestException(`Paid correction tenders must total ${total.toFixed(2)}.`)
        }
        if (afterStatus === 'PARTIALLY_PAID' && (requestedPaid <= EPSILON || requestedPaid >= total - EPSILON)) {
            throw new BadRequestException('Partially paid correction must be greater than zero and less than the sale total.')
        }

        const allocation = rawTenders.length
            ? allocateTenders(requestedPaid, enrichedInputs)
            : { tenders: [], totalApplied: 0, totalTendered: 0, change: 0 }
        if (allocation.tenders.some((tender) => !isCaptured(tender))) {
            throw new BadRequestException(
                'Every correction payment must be an actual verified/captured tender. Pending or receivable tenders cannot be used to mark a sale paid.',
            )
        }
        const afterPaid = round2(allocation.totalApplied)
        const afterOutstanding = round2(total - afterPaid)
        if (afterStatus === 'UNPAID' && afterOutstanding <= EPSILON) {
            throw new BadRequestException('An unpaid correction must leave the full sale outstanding.')
        }

        // Reject repeated corrections that leave the payment record unchanged.
        const signature = (
            status: PosPaymentCorrectionStatus,
            outstanding: number,
            tenders: Array<{ method: string; amount: string | number }>,
        ) =>
            JSON.stringify({
                status,
                outstanding: round2(outstanding).toFixed(2),
                tenders: tenders
                    .map((tender) => ({
                        method: tender.method,
                        amount: round2(Number(tender.amount)).toFixed(2),
                    }))
                    .sort((a, b) =>
                        `${a.method}:${a.amount}`.localeCompare(
                            `${b.method}:${b.amount}`,
                        ),
                    ),
            })
        if (
            signature(beforeStatus, beforeOutstanding, beforeTenders) ===
            signature(afterStatus, afterOutstanding, allocation.tenders)
        ) {
            throw new BadRequestException(
                'The requested correction does not change the recorded payment.',
            )
        }

        if (afterOutstanding > EPSILON) {
            const customerId = order.customerId?.trim()
            if (!customerId || customerId.toUpperCase() === 'WALK-IN') {
                throw new BadRequestException(
                    'An identifiable customer is required before creating or increasing Accounts Receivable.',
                )
            }
            const customer = await this.prisma.sdCustomer.findUnique({
                where: { id: customerId },
                select: { id: true },
            })
            if (!customer) throw new BadRequestException('Customer not found for Accounts Receivable.')
        }

        // Every real correction moves money between cash, clearing and AR
        // accounts, including a method-only or split reallocation. All of them
        // are sensitive; the endpoint still requires POS update permission.
        const requiresApproval = true
        const lines = await this.ficoPosting.resolvePosPaymentCorrectionLines({
            companyId: order.companyId ?? '',
            postingDate: new Date(),
            currencyCode: order.currency || 'PHP',
            branchId: order.branchId,
            reference: order.orderNumber,
            beforeTenders,
            beforeOutstanding,
            afterTenders: allocation.tenders.map((tender) => ({
                method: tender.method,
                amount: tender.amount,
            })),
            afterOutstanding,
        })

        return {
            order: order as PreparedCorrection['order'],
            beforeStatus,
            afterStatus,
            beforePaid,
            afterPaid,
            beforeOutstanding,
            afterOutstanding,
            beforeTenders,
            afterTenders: allocation.tenders,
            originalPayments,
            lines,
            requiresApproval,
        }
    }

    private snapshot(prepared: PreparedCorrection, side: 'before' | 'after') {
        const after = side === 'after'
        return {
            paymentStatus: after ? prepared.afterStatus : prepared.beforeStatus,
            paidAmount: (after ? prepared.afterPaid : prepared.beforePaid).toFixed(2),
            outstandingBalance: (after ? prepared.afterOutstanding : prepared.beforeOutstanding).toFixed(2),
            tenders: after ? prepared.afterTenders.map((tender) => ({
                method: tender.method,
                amount: tender.amount.toFixed(2),
                referenceNumber: tender.referenceNumber,
            })) : prepared.beforeTenders,
        }
    }

    private displayStatus(status: PosPaymentCorrectionStatus) {
        if (status === 'PAID') return 'Paid'
        if (status === 'PARTIALLY_PAID') return 'Partially Paid'
        return 'Unpaid'
    }

    private presentPreview(prepared: PreparedCorrection) {
        return {
            salesOrderId: prepared.order.id,
            orderNumber: prepared.order.orderNumber,
            receiptNumber: prepared.order.receiptNumber,
            current: {
                paymentStatus: this.displayStatus(prepared.beforeStatus),
                paidAmount: prepared.beforePaid,
                outstandingBalance: prepared.beforeOutstanding,
                tenders: prepared.beforeTenders,
            },
            proposed: {
                paymentStatus: this.displayStatus(prepared.afterStatus),
                paidAmount: prepared.afterPaid,
                outstandingBalance: prepared.afterOutstanding,
                tenders: prepared.afterTenders.map((tender) => ({
                    method: tender.method,
                    amount: tender.amount,
                    referenceNumber: tender.referenceNumber,
                })),
            },
            adjustment: {
                lines: prepared.lines.map((line) => ({
                    glAccountId: line.glAccountId,
                    debit: line.debit.toString(),
                    credit: line.credit.toString(),
                    description: line.description,
                })),
                total: prepared.lines.reduce((sum, line) => sum + Number(line.debit), 0),
            },
            requiresApproval: prepared.requiresApproval,
            revenueAndInventoryUnchanged: true,
        }
    }

    private result(correction: {
        id: string
        salesOrderId: string
        status: string
        adjustmentJournalId: string | null
        afterPaymentStatus: string
        afterPaidAmount: Prisma.Decimal
        afterOutstanding: Prisma.Decimal
        correctionReason: string
    }) {
        return {
            correctionId: correction.id,
            salesOrderId: correction.salesOrderId,
            status: correction.status,
            paymentStatus: this.displayStatus(normalizeStatus(correction.afterPaymentStatus)),
            paidAmount: Number(correction.afterPaidAmount),
            outstandingBalance: Number(correction.afterOutstanding),
            adjustmentJournalId: correction.adjustmentJournalId,
            reason: correction.correctionReason,
        }
    }
}
