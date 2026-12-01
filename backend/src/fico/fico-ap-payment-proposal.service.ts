import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { Decimal } from '@prisma/client/runtime/library'
import type { AuthRequestUser } from '../auth/auth.decorator'
import { PrismaService } from '../prisma/prisma.service'
import { FicoCompanyAccessService } from './fico-company-access.service'
import { FicoAccountsPayableService } from './fico-accounts-payable.service'
import {
    CancelFicoApPaymentProposalDto,
    CreateFicoApPaymentProposalDto,
    FicoApPaymentProposalListQueryDto,
    RejectFicoApPaymentProposalDto,
    UpdateFicoApPaymentProposalLinesDto,
} from './dto/fico-ap-payment-proposal.dto'

type Actor = AuthRequestUser | undefined

const MONEY_TOLERANCE = new Decimal('0.01')
const ACTIVE_RESERVATION_STATUSES = ['GENERATED', 'UNDER_REVIEW', 'APPROVED'] as const
const EDITABLE_LINE_STATUSES = ['DRAFT', 'GENERATED', 'UNDER_REVIEW'] as const

function day(value: Date | string) {
    const date = typeof value === 'string' ? new Date(value) : new Date(value)
    if (Number.isNaN(date.getTime())) {
        throw new BadRequestException('A valid date is required.')
    }
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

function money(value: Decimal | Prisma.Decimal | number | string | null | undefined) {
    return new Decimal(value?.toString?.() ?? value ?? 0)
}

function dec(value: Decimal) {
    return value.toDecimalPlaces(4)
}

@Injectable()
export class FicoApPaymentProposalService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
        private readonly accountsPayable: FicoAccountsPayableService,
    ) {}

    async list(query: FicoApPaymentProposalListQueryDto, user: Actor) {
        await this.access.assertAccess(user, query.companyId)
        const statuses = query.status
            ? query.status
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
            : undefined
        const rows = await this.prisma.ficoApPaymentProposal.findMany({
            where: {
                companyId: query.companyId,
                ...(query.supplierId ? { supplierId: query.supplierId } : {}),
                ...(statuses?.length ? { status: { in: statuses } } : {}),
            },
            include: {
                supplier: { select: { id: true, supplierCode: true, supplierName: true } },
                branch: { select: { id: true, code: true, name: true } },
                lines: { select: { supplierId: true, included: true } },
            },
            orderBy: [{ createdAt: 'desc' }],
            take: 200,
        })
        return rows.map((row) => this.serializeHeader(row))
    }

    async get(id: string, companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const proposal = await this.loadProposal(id, companyId)
        return this.serializeDetail(proposal)
    }

    async create(dto: CreateFicoApPaymentProposalDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        const currencyCode = dto.currencyCode.trim().toUpperCase()
        const paymentDate = day(dto.paymentDate)
        if (dto.minAmount != null && dto.maxAmount != null && dto.minAmount > dto.maxAmount) {
            throw new BadRequestException('Minimum payment amount cannot exceed maximum.')
        }
        if (dto.supplierId) {
            const supplier = await this.prisma.mmSupplier.findFirst({
                where: { id: dto.supplierId, deletedAt: null },
                select: { id: true },
            })
            if (!supplier) throw new NotFoundException('Supplier not found.')
        }
        if (dto.branchId) {
            const branch = await this.prisma.branch.findFirst({
                where: { id: dto.branchId, companyId: dto.companyId },
                select: { id: true },
            })
            if (!branch) throw new BadRequestException('Branch does not belong to this company.')
        }

        const proposalNumber = await this.allocateProposalNumber(dto.companyId)
        const created = await this.prisma.ficoApPaymentProposal.create({
            data: {
                companyId: dto.companyId,
                proposalNumber,
                status: 'DRAFT',
                supplierId: dto.supplierId ?? null,
                branchId: dto.branchId ?? null,
                currencyCode,
                paymentMethodCode: dto.paymentMethodCode?.trim().toUpperCase() || null,
                bankAccountId: dto.bankAccountId ?? null,
                supplierBankApprovalId: dto.supplierBankApprovalId ?? null,
                paymentDate,
                dueDateFrom: dto.dueDateFrom ? day(dto.dueDateFrom) : null,
                dueDateTo: dto.dueDateTo ? day(dto.dueDateTo) : null,
                minAmount: dto.minAmount != null ? money(dto.minAmount) : null,
                maxAmount: dto.maxAmount != null ? money(dto.maxAmount) : null,
                includeCredits: dto.includeCredits !== false,
                includeAdvances: dto.includeAdvances !== false,
                applyCashDiscount: dto.applyCashDiscount === true,
                asOfDate: dto.asOfDate ? day(dto.asOfDate) : paymentDate,
                createdBy: user?.id ?? null,
            },
        })
        await this.audit(dto.companyId, user, 'AP_PAYMENT_PROPOSAL_CREATE', created.id, {
            proposalNumber,
            status: 'DRAFT',
        })

        if (dto.generateImmediately) {
            return this.generate(created.id, dto.companyId, user)
        }
        return this.get(created.id, dto.companyId, user)
    }

    async generate(id: string, companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const proposal = await this.prisma.ficoApPaymentProposal.findFirst({
            where: { id, companyId },
        })
        if (!proposal) throw new NotFoundException('Payment proposal not found.')
        if (!['DRAFT', 'GENERATED'].includes(proposal.status)) {
            throw new BadRequestException(
                `Payment proposal in status ${proposal.status} cannot be (re)generated.`,
            )
        }

        const selection = await this.selectEligibleItems(proposal)
        if (!selection.liabilities.length) {
            throw new BadRequestException(
                'No eligible supplier liabilities match the payment proposal criteria.',
            )
        }

        const openItemIds = [
            ...selection.liabilities.map((item) => item.id),
            ...selection.credits.map((item) => item.id),
            ...selection.advances.map((item) => item.id),
        ]

        try {
            await this.prisma.$transaction(
                async (tx) => {
                    for (const openItemId of [...new Set(openItemIds)]) {
                        await tx.$queryRaw`
                            SELECT id FROM fico_ap_open_items
                            WHERE id = ${openItemId}
                            FOR UPDATE
                        `
                    }
                    await this.assertNoForeignReservations(tx, openItemIds, proposal.id)

                    if (proposal.status === 'GENERATED') {
                        await tx.ficoApPaymentProposalLine.deleteMany({
                            where: { proposalId: proposal.id },
                        })
                    }

                    const planned = this.buildPlannedLines(proposal, selection)
                    if (!planned.lines.length) {
                        throw new BadRequestException(
                            'Payment proposal generation produced no includable lines.',
                        )
                    }

                    await tx.ficoApPaymentProposalLine.createMany({
                        data: planned.lines.map((line) => ({
                            proposalId: proposal.id,
                            supplierId: line.supplierId,
                            openItemId: line.openItemId,
                            lineRole: line.lineRole,
                            proposedAmount: line.proposedAmount,
                            discountAmount: line.discountAmount,
                            withholdingAmount: line.withholdingAmount,
                            netPayAmount: line.netPayAmount,
                            included: true,
                            reservationStatus: 'RESERVED',
                        })),
                    })

                    await tx.ficoApPaymentProposal.update({
                        where: { id: proposal.id },
                        data: {
                            status: 'GENERATED',
                            grossLiability: planned.totals.grossLiability,
                            creditApplied: planned.totals.creditApplied,
                            advanceApplied: planned.totals.advanceApplied,
                            discountAmount: planned.totals.discountAmount,
                            withholdingAmount: planned.totals.withholdingAmount,
                            netDisbursement: planned.totals.netDisbursement,
                            lineCount: planned.lines.length,
                            generatedAt: new Date(),
                            generatedBy: user?.id ?? null,
                        },
                    })

                    await tx.ficoAccountingAuditLog.create({
                        data: {
                            companyId,
                            actorId: user?.id ?? null,
                            action: 'AP_PAYMENT_PROPOSAL_GENERATE',
                            entityType: 'FicoApPaymentProposal',
                            entityId: proposal.id,
                            newValues: {
                                lineCount: planned.lines.length,
                                netDisbursement: planned.totals.netDisbursement.toString(),
                                status: 'GENERATED',
                            },
                        },
                    })
                },
                { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
            )
        } catch (error) {
            if (
                error instanceof Prisma.PrismaClientKnownRequestError &&
                error.code === 'P2002'
            ) {
                throw new ConflictException(
                    'One or more open items are already reserved by another active payment proposal.',
                )
            }
            throw error
        }

        return this.get(id, companyId, user)
    }

    async updateLines(id: string, dto: UpdateFicoApPaymentProposalLinesDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        const proposal = await this.loadProposal(id, dto.companyId)
        if (!EDITABLE_LINE_STATUSES.includes(proposal.status as any)) {
            throw new BadRequestException(
                `Lines cannot be edited while the proposal is ${proposal.status}.`,
            )
        }

        await this.prisma.$transaction(async (tx) => {
            for (const patch of dto.lines) {
                const line = proposal.lines.find((row) => row.id === patch.lineId)
                if (!line) {
                    throw new BadRequestException(`Proposal line ${patch.lineId} was not found.`)
                }
                if (line.reservationStatus !== 'RESERVED') {
                    throw new BadRequestException('Only reserved proposal lines can be edited.')
                }
                const nextIncluded = patch.included ?? line.included
                let nextProposed = money(line.proposedAmount)
                if (patch.proposedAmount != null) {
                    nextProposed = money(patch.proposedAmount)
                    const openAmount = money(line.openItem.openAmount)
                    if (!nextProposed.gt(0) || nextProposed.gt(openAmount.plus(MONEY_TOLERANCE))) {
                        throw new BadRequestException(
                            'Proposed amount must be greater than zero and not exceed remaining open amount.',
                        )
                    }
                    if (line.lineRole !== 'LIABILITY') {
                        throw new BadRequestException(
                            'Only liability line amounts can be overridden on the payment proposal.',
                        )
                    }
                }
                const discount = nextIncluded ? money(line.discountAmount) : new Decimal(0)
                const withholding = nextIncluded ? money(line.withholdingAmount) : new Decimal(0)
                const netPay =
                    line.lineRole === 'LIABILITY'
                        ? dec(nextProposed.minus(discount).minus(withholding))
                        : dec(nextProposed)

                if (line.lineRole === 'LIABILITY' && nextIncluded && netPay.lt(0)) {
                    throw new BadRequestException(
                        'Proposal line would over-allocate after discount / withholding.',
                    )
                }

                await tx.ficoApPaymentProposalLine.update({
                    where: { id: line.id },
                    data: {
                        included: nextIncluded,
                        proposedAmount: nextProposed,
                        netPayAmount: nextIncluded ? netPay : new Decimal(0),
                        overrideReason: patch.overrideReason?.trim() || line.overrideReason,
                        reservationStatus: nextIncluded ? 'RESERVED' : 'RELEASED',
                    },
                })
            }

            const refreshed = await tx.ficoApPaymentProposalLine.findMany({
                where: { proposalId: proposal.id },
            })
            const totals = this.totalsFromLines(refreshed)
            await tx.ficoApPaymentProposal.update({
                where: { id: proposal.id },
                data: {
                    ...totals,
                    lineCount: refreshed.filter((row) => row.included).length,
                },
            })
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId: dto.companyId,
                    actorId: user?.id ?? null,
                    action: 'AP_PAYMENT_PROPOSAL_LINES_UPDATE',
                    entityType: 'FicoApPaymentProposal',
                    entityId: proposal.id,
                    newValues: {
                        patchCount: dto.lines.length,
                        netDisbursement: totals.netDisbursement.toString(),
                    },
                },
            })
        })

        return this.get(id, dto.companyId, user)
    }

    async submit(id: string, companyId: string, user: Actor) {
        return this.transition(id, companyId, user, {
            from: ['GENERATED'],
            to: 'UNDER_REVIEW',
            action: 'AP_PAYMENT_PROPOSAL_SUBMIT',
            stamp: { submittedAt: new Date(), submittedBy: user?.id ?? null },
        })
    }

    async approve(id: string, companyId: string, user: Actor) {
        return this.transition(id, companyId, user, {
            from: ['UNDER_REVIEW', 'GENERATED'],
            to: 'APPROVED',
            action: 'AP_PAYMENT_PROPOSAL_APPROVE',
            stamp: { approvedAt: new Date(), approvedBy: user?.id ?? null },
            assertNoJournal: true,
        })
    }

    async reject(id: string, dto: RejectFicoApPaymentProposalDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        const proposal = await this.loadProposal(id, dto.companyId)
        if (!['UNDER_REVIEW', 'GENERATED'].includes(proposal.status)) {
            throw new BadRequestException(
                `Payment proposal in status ${proposal.status} cannot be rejected.`,
            )
        }
        await this.prisma.$transaction(async (tx) => {
            await this.releaseReservations(tx, proposal.id)
            await tx.ficoApPaymentProposal.update({
                where: { id: proposal.id },
                data: {
                    status: 'REJECTED',
                    rejectedAt: new Date(),
                    rejectedBy: user?.id ?? null,
                    rejectionReason: dto.reason.trim(),
                },
            })
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId: dto.companyId,
                    actorId: user?.id ?? null,
                    action: 'AP_PAYMENT_PROPOSAL_REJECT',
                    entityType: 'FicoApPaymentProposal',
                    entityId: proposal.id,
                    newValues: { status: 'REJECTED', reason: dto.reason.trim() },
                },
            })
        })
        return this.get(id, dto.companyId, user)
    }

    async cancel(id: string, dto: CancelFicoApPaymentProposalDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        const proposal = await this.loadProposal(id, dto.companyId)
        if (['CONVERTED', 'CANCELLED', 'EXPIRED'].includes(proposal.status)) {
            throw new BadRequestException(
                `Payment proposal in status ${proposal.status} cannot be cancelled.`,
            )
        }
        await this.prisma.$transaction(async (tx) => {
            await this.releaseReservations(tx, proposal.id)
            await tx.ficoApPaymentProposal.update({
                where: { id: proposal.id },
                data: {
                    status: 'CANCELLED',
                    cancelledAt: new Date(),
                    cancelledBy: user?.id ?? null,
                    cancelReason: dto.reason?.trim() || null,
                },
            })
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId: dto.companyId,
                    actorId: user?.id ?? null,
                    action: 'AP_PAYMENT_PROPOSAL_CANCEL',
                    entityType: 'FicoApPaymentProposal',
                    entityId: proposal.id,
                    newValues: { status: 'CANCELLED', reason: dto.reason?.trim() || null },
                },
            })
        })
        return this.get(id, dto.companyId, user)
    }

    async expire(id: string, companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const proposal = await this.loadProposal(id, companyId)
        if (!ACTIVE_RESERVATION_STATUSES.includes(proposal.status as any)) {
            throw new BadRequestException(
                `Payment proposal in status ${proposal.status} cannot be expired.`,
            )
        }
        await this.prisma.$transaction(async (tx) => {
            await this.releaseReservations(tx, proposal.id)
            await tx.ficoApPaymentProposal.update({
                where: { id: proposal.id },
                data: {
                    status: 'EXPIRED',
                    expiredAt: new Date(),
                },
            })
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId,
                    actorId: user?.id ?? null,
                    action: 'AP_PAYMENT_PROPOSAL_EXPIRE',
                    entityType: 'FicoApPaymentProposal',
                    entityId: proposal.id,
                    newValues: { status: 'EXPIRED' },
                },
            })
        })
        return this.get(id, companyId, user)
    }

    /**
     * Converts an APPROVED proposal into actual clearing + payment postings.
     * Journals are created only inside existing postClearing / postPayment.
     */
    async convert(id: string, companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const proposal = await this.loadProposal(id, companyId)
        if (proposal.status !== 'APPROVED') {
            throw new BadRequestException(
                'Only an approved payment proposal can be converted to payment.',
            )
        }

        const included = proposal.lines.filter(
            (line) => line.included && line.reservationStatus === 'RESERVED',
        )
        if (!included.length) {
            throw new BadRequestException('Payment proposal has no reserved included lines.')
        }

        const discountTotal = included.reduce(
            (sum, line) => sum.plus(money(line.discountAmount)),
            new Decimal(0),
        )
        if (discountTotal.gt(MONEY_TOLERANCE)) {
            throw new BadRequestException(
                'Cash discount is calculated on this proposal, but payment-time discount G/L posting is not configured. Clear applyCashDiscount / exclude discount before convert, or configure PURCHASE_DISCOUNT determination first.',
            )
        }

        // Revalidate remaining open amounts and blocks before any financial posting.
        for (const line of included) {
            const item = line.openItem
            if (!['OPEN', 'PARTIALLY_CLEARED'].includes(item.status)) {
                throw new ConflictException(
                    `Open item ${item.id} is no longer available for settlement.`,
                )
            }
            if (item.paymentBlocked || item.document.paymentBlocked) {
                throw new ConflictException(`Open item ${item.id} is payment-blocked.`)
            }
            if (money(line.proposedAmount).gt(money(item.openAmount).plus(MONEY_TOLERANCE))) {
                throw new ConflictException(
                    `Open item ${item.id} remaining amount is below the proposed allocation.`,
                )
            }
        }

        const bySupplier = new Map<string, typeof included>()
        for (const line of included) {
            const bucket = bySupplier.get(line.supplierId) ?? []
            bucket.push(line)
            bySupplier.set(line.supplierId, bucket)
        }

        const paymentIds: string[] = []
        const clearingIds: string[] = []

        for (const [supplierId, lines] of bySupplier) {
            const liabilities = lines.filter((line) => line.lineRole === 'LIABILITY')
            const credits = lines.filter((line) =>
                ['CREDIT_APPLY', 'ADVANCE_APPLY'].includes(line.lineRole),
            )

            // Pair credits/advances against liabilities for clearing.
            if (credits.length) {
                if (!liabilities.length) {
                    throw new BadRequestException(
                        'Credit / advance application requires at least one liability line for the supplier.',
                    )
                }
                const remainingLiability = new Map(
                    liabilities.map((line) => [line.openItemId, money(line.proposedAmount)]),
                )
                const clearingAllocations: Array<{
                    debitOpenItemId: string
                    creditOpenItemId: string
                    amount: number
                }> = []
                for (const credit of credits) {
                    let remainingCredit = money(credit.proposedAmount)
                    for (const liability of liabilities) {
                        if (!remainingCredit.gt(0)) break
                        const avail = remainingLiability.get(liability.openItemId) ?? new Decimal(0)
                        if (!avail.gt(0)) continue
                        const apply = Decimal.min(remainingCredit, avail)
                        clearingAllocations.push({
                            debitOpenItemId: credit.openItemId,
                            creditOpenItemId: liability.openItemId,
                            amount: Number(apply.toFixed(4)),
                        })
                        remainingLiability.set(liability.openItemId, avail.minus(apply))
                        remainingCredit = remainingCredit.minus(apply)
                    }
                    if (remainingCredit.gt(MONEY_TOLERANCE)) {
                        throw new BadRequestException(
                            'Proposal over-allocates supplier credits / advances versus selected liabilities.',
                        )
                    }
                }

                const clearing = await this.accountsPayable.postClearing(
                    {
                        companyId,
                        supplierId,
                        clearingDate: proposal.paymentDate.toISOString().slice(0, 10),
                        currencyCode: proposal.currencyCode,
                        reference: proposal.proposalNumber,
                        idempotencyKey: `AP_PAYMENT_PROPOSAL:${proposal.id}:CLR:${supplierId}`,
                        allocations: clearingAllocations,
                    },
                    user,
                )
                if (clearing.id) clearingIds.push(String(clearing.id))
                for (const credit of credits) {
                    await this.prisma.ficoApPaymentProposalLine.update({
                        where: { id: credit.id },
                        data: {
                            clearingId: clearing.id ? String(clearing.id) : null,
                            reservationStatus: 'CONSUMED',
                        },
                    })
                }
            }

            // Refresh open amounts after clearing, then post cash/bank payment for remainder.
            const paymentAllocations: Array<{ openItemId: string; amount: number }> = []
            for (const liability of liabilities) {
                const refreshed = await this.prisma.ficoApOpenItem.findUnique({
                    where: { id: liability.openItemId },
                    select: { openAmount: true, status: true, paymentBlocked: true },
                })
                if (!refreshed || !['OPEN', 'PARTIALLY_CLEARED'].includes(refreshed.status)) {
                    continue
                }
                if (refreshed.paymentBlocked) {
                    throw new ConflictException(
                        `Open item ${liability.openItemId} became payment-blocked during convert.`,
                    )
                }
                const payAmount = Decimal.min(
                    money(liability.netPayAmount),
                    money(refreshed.openAmount),
                )
                if (payAmount.gt(MONEY_TOLERANCE)) {
                    paymentAllocations.push({
                        openItemId: liability.openItemId,
                        amount: Number(payAmount.toFixed(4)),
                    })
                }
            }

            if (paymentAllocations.length) {
                const payment = await this.accountsPayable.postPayment(
                    {
                        companyId,
                        supplierId,
                        paymentDate: proposal.paymentDate.toISOString().slice(0, 10),
                        currencyCode: proposal.currencyCode,
                        paymentMethodCode: proposal.paymentMethodCode ?? undefined,
                        bankAccountId: proposal.bankAccountId ?? undefined,
                        supplierBankApprovalId: proposal.supplierBankApprovalId ?? undefined,
                        paymentReference: proposal.proposalNumber,
                        idempotencyKey: `AP_PAYMENT_PROPOSAL:${proposal.id}:PAY:${supplierId}`,
                        paymentProposalId: proposal.id,
                        allocations: paymentAllocations,
                    },
                    user,
                )
                if (payment.id) paymentIds.push(String(payment.id))
                for (const liability of liabilities) {
                    await this.prisma.ficoApPaymentProposalLine.update({
                        where: { id: liability.id },
                        data: {
                            paymentId: payment.id ? String(payment.id) : null,
                            reservationStatus: 'CONSUMED',
                        },
                    })
                }
            } else {
                for (const liability of liabilities) {
                    await this.prisma.ficoApPaymentProposalLine.update({
                        where: { id: liability.id },
                        data: { reservationStatus: 'CONSUMED' },
                    })
                }
            }
        }

        await this.prisma.ficoApPaymentProposal.update({
            where: { id: proposal.id },
            data: {
                status: 'CONVERTED',
                convertedAt: new Date(),
                convertedBy: user?.id ?? null,
            },
        })
        await this.audit(companyId, user, 'AP_PAYMENT_PROPOSAL_CONVERT', proposal.id, {
            status: 'CONVERTED',
            paymentIds,
            clearingIds,
        })

        return {
            ...(await this.get(id, companyId, user)),
            paymentIds,
            clearingIds,
        }
    }

    // ─── selection / calculation ───────────────────────────────────────────

    private async selectEligibleItems(proposal: {
        id: string
        companyId: string
        supplierId: string | null
        branchId: string | null
        currencyCode: string
        paymentDate: Date
        dueDateFrom: Date | null
        dueDateTo: Date | null
        minAmount: Prisma.Decimal | null
        maxAmount: Prisma.Decimal | null
        includeCredits: boolean
        includeAdvances: boolean
        applyCashDiscount: boolean
    }) {
        const baseWhere: Prisma.FicoApOpenItemWhereInput = {
            companyId: proposal.companyId,
            currencyCode: proposal.currencyCode,
            status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
            paymentBlocked: false,
            openAmount: { gt: 0 },
            ...(proposal.supplierId ? { supplierId: proposal.supplierId } : {}),
            ...(proposal.branchId ? { branchId: proposal.branchId } : {}),
            document: {
                status: 'POSTED',
                paymentBlocked: false,
            },
        }

        const dueFilter: Prisma.FicoApOpenItemWhereInput = {}
        if (proposal.dueDateFrom || proposal.dueDateTo) {
            dueFilter.dueDate = {
                ...(proposal.dueDateFrom ? { gte: proposal.dueDateFrom } : {}),
                ...(proposal.dueDateTo ? { lte: proposal.dueDateTo } : {}),
            }
        }

        const liabilities = await this.prisma.ficoApOpenItem.findMany({
            where: {
                ...baseWhere,
                ...dueFilter,
                direction: 'CREDIT',
            },
            include: {
                document: {
                    select: {
                        id: true,
                        status: true,
                        journalEntryId: true,
                        paymentBlocked: true,
                        paymentTermsSnapshot: true,
                        withholdingAmount: true,
                        baselineDate: true,
                        dueDate: true,
                        referenceNumber: true,
                        documentType: true,
                    },
                },
                supplier: { select: { id: true, supplierCode: true, supplierName: true } },
            },
            orderBy: [{ supplierId: 'asc' }, { dueDate: 'asc' }],
        })

        const companyAccounts = await this.prisma.ficoSupplierCompanyAccount.findMany({
            where: {
                companyId: proposal.companyId,
                supplierId: { in: [...new Set(liabilities.map((item) => item.supplierId))] },
            },
            select: {
                supplierId: true,
                paymentBlocked: true,
                postingBlocked: true,
                reconciliationAccountId: true,
                transactionCurrencyCode: true,
            },
        })
        const accountBySupplier = new Map(
            companyAccounts.map((row) => [row.supplierId, row] as const),
        )

        const reservedElsewhere = await this.prisma.ficoApPaymentProposalLine.findMany({
            where: {
                openItemId: { in: liabilities.map((item) => item.id) },
                reservationStatus: 'RESERVED',
                proposalId: { not: proposal.id },
                proposal: { status: { in: [...ACTIVE_RESERVATION_STATUSES] } },
            },
            select: { openItemId: true },
        })
        const reservedSet = new Set(reservedElsewhere.map((row) => row.openItemId))

        const eligibleLiabilities = liabilities.filter((item) => {
            if (!item.document?.journalEntryId) return false
            if (reservedSet.has(item.id)) return false
            const profile = accountBySupplier.get(item.supplierId)
            if (!profile || !profile.reconciliationAccountId) return false
            if (profile.paymentBlocked) return false
            if (
                profile.transactionCurrencyCode &&
                profile.transactionCurrencyCode.toUpperCase() !== proposal.currencyCode
            ) {
                return false
            }
            const amount = money(item.openAmount)
            if (proposal.minAmount != null && amount.lt(money(proposal.minAmount))) return false
            if (proposal.maxAmount != null && amount.gt(money(proposal.maxAmount))) return false
            return true
        })

        const supplierIds = [...new Set(eligibleLiabilities.map((item) => item.supplierId))]
        let credits: typeof liabilities = []
        let advances: typeof liabilities = []
        if (supplierIds.length && (proposal.includeCredits || proposal.includeAdvances)) {
            const debitItems = await this.prisma.ficoApOpenItem.findMany({
                where: {
                    ...baseWhere,
                    supplierId: { in: supplierIds },
                    direction: 'DEBIT',
                    itemType: {
                        in: [
                            ...(proposal.includeCredits ? ['CREDIT_MEMO'] : []),
                            ...(proposal.includeAdvances ? ['ADVANCE'] : []),
                        ],
                    },
                },
                include: {
                    document: {
                        select: {
                            id: true,
                            status: true,
                            journalEntryId: true,
                            paymentBlocked: true,
                            paymentTermsSnapshot: true,
                            withholdingAmount: true,
                            baselineDate: true,
                            dueDate: true,
                            referenceNumber: true,
                            documentType: true,
                        },
                    },
                    supplier: { select: { id: true, supplierCode: true, supplierName: true } },
                },
                orderBy: [{ supplierId: 'asc' }, { baselineDate: 'asc' }],
            })
            const debitReserved = await this.prisma.ficoApPaymentProposalLine.findMany({
                where: {
                    openItemId: { in: debitItems.map((item) => item.id) },
                    reservationStatus: 'RESERVED',
                    proposalId: { not: proposal.id },
                    proposal: { status: { in: [...ACTIVE_RESERVATION_STATUSES] } },
                },
                select: { openItemId: true },
            })
            const debitReservedSet = new Set(debitReserved.map((row) => row.openItemId))
            for (const item of debitItems) {
                if (debitReservedSet.has(item.id)) continue
                if (item.itemType === 'CREDIT_MEMO') credits.push(item)
                if (item.itemType === 'ADVANCE') advances.push(item)
            }
        }

        return { liabilities: eligibleLiabilities, credits, advances }
    }

    private buildPlannedLines(
        proposal: {
            applyCashDiscount: boolean
            paymentDate: Date
        },
        selection: Awaited<ReturnType<FicoApPaymentProposalService['selectEligibleItems']>>,
    ) {
        type Planned = {
            supplierId: string
            openItemId: string
            lineRole: 'LIABILITY' | 'CREDIT_APPLY' | 'ADVANCE_APPLY'
            proposedAmount: Decimal
            discountAmount: Decimal
            withholdingAmount: Decimal
            netPayAmount: Decimal
        }
        const lines: Planned[] = []

        const creditsBySupplier = new Map<string, typeof selection.credits>()
        for (const item of selection.credits) {
            const bucket = creditsBySupplier.get(item.supplierId) ?? []
            bucket.push(item)
            creditsBySupplier.set(item.supplierId, bucket)
        }
        const advancesBySupplier = new Map<string, typeof selection.advances>()
        for (const item of selection.advances) {
            const bucket = advancesBySupplier.get(item.supplierId) ?? []
            bucket.push(item)
            advancesBySupplier.set(item.supplierId, bucket)
        }

        const creditRemaining = new Map(
            selection.credits.map((item) => [item.id, money(item.openAmount)] as const),
        )
        const advanceRemaining = new Map(
            selection.advances.map((item) => [item.id, money(item.openAmount)] as const),
        )
        const creditApplied = new Map<string, Decimal>()
        const advanceApplied = new Map<string, Decimal>()

        for (const liability of selection.liabilities) {
            let remaining = money(liability.openAmount)
            const discount = proposal.applyCashDiscount
                ? this.cashDiscountForItem(liability, proposal.paymentDate, remaining)
                : new Decimal(0)

            for (const credit of creditsBySupplier.get(liability.supplierId) ?? []) {
                if (!remaining.gt(0)) break
                const avail = creditRemaining.get(credit.id) ?? new Decimal(0)
                if (!avail.gt(0)) continue
                const apply = Decimal.min(remaining, avail)
                creditRemaining.set(credit.id, avail.minus(apply))
                creditApplied.set(
                    credit.id,
                    (creditApplied.get(credit.id) ?? new Decimal(0)).plus(apply),
                )
                remaining = remaining.minus(apply)
            }
            for (const advance of advancesBySupplier.get(liability.supplierId) ?? []) {
                if (!remaining.gt(0)) break
                const avail = advanceRemaining.get(advance.id) ?? new Decimal(0)
                if (!avail.gt(0)) continue
                const apply = Decimal.min(remaining, avail)
                advanceRemaining.set(advance.id, avail.minus(apply))
                advanceApplied.set(
                    advance.id,
                    (advanceApplied.get(advance.id) ?? new Decimal(0)).plus(apply),
                )
                remaining = remaining.minus(apply)
            }

            const proposed = money(liability.openAmount)
            const netPay = dec(proposed.minus(discount))
            lines.push({
                supplierId: liability.supplierId,
                openItemId: liability.id,
                lineRole: 'LIABILITY',
                proposedAmount: dec(proposed),
                discountAmount: dec(discount),
                withholdingAmount: new Decimal(0),
                netPayAmount: netPay.gt(0) ? netPay : new Decimal(0),
            })
        }

        for (const [openItemId, amount] of creditApplied) {
            if (!amount.gt(0)) continue
            const item = selection.credits.find((row) => row.id === openItemId)!
            lines.push({
                supplierId: item.supplierId,
                openItemId,
                lineRole: 'CREDIT_APPLY',
                proposedAmount: dec(amount),
                discountAmount: new Decimal(0),
                withholdingAmount: new Decimal(0),
                netPayAmount: new Decimal(0),
            })
        }
        for (const [openItemId, amount] of advanceApplied) {
            if (!amount.gt(0)) continue
            const item = selection.advances.find((row) => row.id === openItemId)!
            lines.push({
                supplierId: item.supplierId,
                openItemId,
                lineRole: 'ADVANCE_APPLY',
                proposedAmount: dec(amount),
                discountAmount: new Decimal(0),
                withholdingAmount: new Decimal(0),
                netPayAmount: new Decimal(0),
            })
        }

        // Net cash out = liability nets − applied credits/advances (credits reduce cash need).
        const totals = this.totalsFromPlanned(lines)
        return { lines, totals }
    }

    private cashDiscountForItem(
        item: {
            baselineDate: Date
            document: { paymentTermsSnapshot: unknown }
        },
        paymentDate: Date,
        amount: Decimal,
    ) {
        const snapshot = item.document.paymentTermsSnapshot as
            | { discountDays?: number | null; discountPercent?: string | number | null }
            | null
        const days = Number(snapshot?.discountDays ?? 0)
        const percent = money(snapshot?.discountPercent ?? 0)
        if (!days || !percent.gt(0)) return new Decimal(0)
        const deadline = new Date(item.baselineDate)
        deadline.setUTCDate(deadline.getUTCDate() + days)
        if (paymentDate > deadline) return new Decimal(0)
        return dec(amount.mul(percent).div(100))
    }

    private totalsFromPlanned(
        lines: Array<{
            lineRole: string
            proposedAmount: Decimal
            discountAmount: Decimal
            withholdingAmount: Decimal
            netPayAmount: Decimal
            included?: boolean
        }>,
    ) {
        let grossLiability = new Decimal(0)
        let creditApplied = new Decimal(0)
        let advanceApplied = new Decimal(0)
        let discountAmount = new Decimal(0)
        let withholdingAmount = new Decimal(0)
        for (const line of lines) {
            if (line.included === false) continue
            if (line.lineRole === 'LIABILITY') {
                grossLiability = grossLiability.plus(line.proposedAmount)
                discountAmount = discountAmount.plus(line.discountAmount)
                withholdingAmount = withholdingAmount.plus(line.withholdingAmount)
            } else if (line.lineRole === 'CREDIT_APPLY') {
                creditApplied = creditApplied.plus(line.proposedAmount)
            } else if (line.lineRole === 'ADVANCE_APPLY') {
                advanceApplied = advanceApplied.plus(line.proposedAmount)
            }
        }
        const netDisbursement = dec(
            grossLiability
                .minus(creditApplied)
                .minus(advanceApplied)
                .minus(discountAmount)
                .minus(withholdingAmount),
        )
        if (netDisbursement.lt(0)) {
            throw new BadRequestException(
                'Proposal calculations would over-allocate credits / advances against liabilities.',
            )
        }
        return {
            grossLiability: dec(grossLiability),
            creditApplied: dec(creditApplied),
            advanceApplied: dec(advanceApplied),
            discountAmount: dec(discountAmount),
            withholdingAmount: dec(withholdingAmount),
            netDisbursement,
        }
    }

    private totalsFromLines(
        lines: Array<{
            lineRole: string
            proposedAmount: Prisma.Decimal
            discountAmount: Prisma.Decimal
            withholdingAmount: Prisma.Decimal
            netPayAmount: Prisma.Decimal
            included: boolean
        }>,
    ) {
        return this.totalsFromPlanned(
            lines.map((line) => ({
                lineRole: line.lineRole,
                proposedAmount: money(line.proposedAmount),
                discountAmount: money(line.discountAmount),
                withholdingAmount: money(line.withholdingAmount),
                netPayAmount: money(line.netPayAmount),
                included: line.included,
            })),
        )
    }

    // ─── helpers ───────────────────────────────────────────────────────────

    private async transition(
        id: string,
        companyId: string,
        user: Actor,
        opts: {
            from: string[]
            to: string
            action: string
            stamp: Record<string, unknown>
            assertNoJournal?: boolean
        },
    ) {
        await this.access.assertAccess(user, companyId)
        const proposal = await this.loadProposal(id, companyId)
        if (!opts.from.includes(proposal.status)) {
            throw new BadRequestException(
                `Payment proposal in status ${proposal.status} cannot move to ${opts.to}.`,
            )
        }
        if (opts.assertNoJournal) {
            // Explicit Phase 10 invariant: approval never posts.
        }
        await this.prisma.ficoApPaymentProposal.update({
            where: { id },
            data: {
                status: opts.to,
                ...opts.stamp,
            },
        })
        await this.audit(companyId, user, opts.action, id, { status: opts.to })
        return this.get(id, companyId, user)
    }

    private async releaseReservations(tx: Prisma.TransactionClient, proposalId: string) {
        await tx.ficoApPaymentProposalLine.updateMany({
            where: { proposalId, reservationStatus: 'RESERVED' },
            data: { reservationStatus: 'RELEASED', included: false },
        })
    }

    private async assertNoForeignReservations(
        tx: Prisma.TransactionClient,
        openItemIds: string[],
        proposalId: string,
    ) {
        if (!openItemIds.length) return
        const conflicts = await tx.ficoApPaymentProposalLine.findMany({
            where: {
                openItemId: { in: openItemIds },
                reservationStatus: 'RESERVED',
                proposalId: { not: proposalId },
                proposal: { status: { in: [...ACTIVE_RESERVATION_STATUSES] } },
            },
            select: { openItemId: true, proposal: { select: { proposalNumber: true } } },
            take: 5,
        })
        if (conflicts.length) {
            throw new ConflictException(
                `Open item(s) already reserved on proposal ${conflicts
                    .map((row) => row.proposal.proposalNumber)
                    .join(', ')}.`,
            )
        }
    }

    private async allocateProposalNumber(companyId: string) {
        const year = new Date().getUTCFullYear()
        const prefix = `APP-${year}-`
        const latest = await this.prisma.ficoApPaymentProposal.findFirst({
            where: { companyId, proposalNumber: { startsWith: prefix } },
            orderBy: { proposalNumber: 'desc' },
            select: { proposalNumber: true },
        })
        const lastSeq = latest ? Number(latest.proposalNumber.slice(prefix.length)) : 0
        const next = Number.isFinite(lastSeq) ? lastSeq + 1 : 1
        return `${prefix}${String(next).padStart(6, '0')}`
    }

    private async loadProposal(id: string, companyId: string) {
        const proposal = await this.prisma.ficoApPaymentProposal.findFirst({
            where: { id, companyId },
            include: {
                supplier: { select: { id: true, supplierCode: true, supplierName: true } },
                branch: { select: { id: true, code: true, name: true } },
                lines: {
                    include: {
                        supplier: {
                            select: { id: true, supplierCode: true, supplierName: true },
                        },
                        openItem: {
                            include: {
                                document: {
                                    select: {
                                        id: true,
                                        referenceNumber: true,
                                        documentType: true,
                                        journalEntryId: true,
                                        paymentBlocked: true,
                                        paymentTermsSnapshot: true,
                                        withholdingAmount: true,
                                        baselineDate: true,
                                        dueDate: true,
                                        status: true,
                                    },
                                },
                            },
                        },
                    },
                    orderBy: [{ supplierId: 'asc' }, { createdAt: 'asc' }],
                },
            },
        })
        if (!proposal) throw new NotFoundException('Payment proposal not found.')
        return proposal
    }

    private async audit(
        companyId: string,
        user: Actor,
        action: string,
        entityId: string,
        newValues: Record<string, unknown>,
    ) {
        await this.prisma.ficoAccountingAuditLog.create({
            data: {
                companyId,
                actorId: user?.id ?? null,
                action,
                entityType: 'FicoApPaymentProposal',
                entityId,
                newValues: newValues as Prisma.InputJsonValue,
            },
        })
    }

    private serializeHeader(row: any) {
        const supplierIds = new Set(
            (row.lines ?? [])
                .filter((line: any) => line.included !== false)
                .map((line: any) => line.supplierId),
        )
        return {
            id: row.id,
            proposalNumber: row.proposalNumber,
            status: row.status,
            companyId: row.companyId,
            supplierId: row.supplierId,
            supplier: row.supplier,
            branchId: row.branchId,
            branch: row.branch,
            currencyCode: row.currencyCode,
            paymentMethodCode: row.paymentMethodCode,
            bankAccountId: row.bankAccountId,
            paymentDate: row.paymentDate,
            dueDateFrom: row.dueDateFrom,
            dueDateTo: row.dueDateTo,
            minAmount: row.minAmount?.toString?.() ?? row.minAmount,
            maxAmount: row.maxAmount?.toString?.() ?? row.maxAmount,
            includeCredits: row.includeCredits,
            includeAdvances: row.includeAdvances,
            applyCashDiscount: row.applyCashDiscount,
            grossLiability: money(row.grossLiability).toString(),
            creditApplied: money(row.creditApplied).toString(),
            advanceApplied: money(row.advanceApplied).toString(),
            discountAmount: money(row.discountAmount).toString(),
            withholdingAmount: money(row.withholdingAmount).toString(),
            netDisbursement: money(row.netDisbursement).toString(),
            lineCount: row.lineCount,
            supplierCount: supplierIds.size || (row.supplierId ? 1 : undefined),
            createdAt: row.createdAt,
            generatedAt: row.generatedAt,
            approvedAt: row.approvedAt,
            convertedAt: row.convertedAt,
        }
    }

    private serializeDetail(proposal: Awaited<ReturnType<FicoApPaymentProposalService['loadProposal']>>) {
        const header = this.serializeHeader(proposal)
        const suppliers = new Map<
            string,
            {
                supplierId: string
                supplier: { id: string; supplierCode: string; supplierName: string }
                grossLiability: Decimal
                creditApplied: Decimal
                advanceApplied: Decimal
                discountAmount: Decimal
                netDisbursement: Decimal
                lines: any[]
            }
        >()

        for (const line of proposal.lines) {
            const bucket =
                suppliers.get(line.supplierId) ??
                {
                    supplierId: line.supplierId,
                    supplier: line.supplier,
                    grossLiability: new Decimal(0),
                    creditApplied: new Decimal(0),
                    advanceApplied: new Decimal(0),
                    discountAmount: new Decimal(0),
                    netDisbursement: new Decimal(0),
                    lines: [],
                }
            const proposed = money(line.proposedAmount)
            const discount = money(line.discountAmount)
            if (line.included) {
                if (line.lineRole === 'LIABILITY') {
                    bucket.grossLiability = bucket.grossLiability.plus(proposed)
                    bucket.discountAmount = bucket.discountAmount.plus(discount)
                    bucket.netDisbursement = bucket.netDisbursement.plus(money(line.netPayAmount))
                } else if (line.lineRole === 'CREDIT_APPLY') {
                    bucket.creditApplied = bucket.creditApplied.plus(proposed)
                    bucket.netDisbursement = bucket.netDisbursement.minus(proposed)
                } else if (line.lineRole === 'ADVANCE_APPLY') {
                    bucket.advanceApplied = bucket.advanceApplied.plus(proposed)
                    bucket.netDisbursement = bucket.netDisbursement.minus(proposed)
                }
            }
            bucket.lines.push({
                id: line.id,
                openItemId: line.openItemId,
                lineRole: line.lineRole,
                proposedAmount: proposed.toString(),
                discountAmount: discount.toString(),
                withholdingAmount: money(line.withholdingAmount).toString(),
                netPayAmount: money(line.netPayAmount).toString(),
                included: line.included,
                overrideReason: line.overrideReason,
                reservationStatus: line.reservationStatus,
                paymentId: line.paymentId,
                clearingId: line.clearingId,
                openItem: {
                    id: line.openItem.id,
                    openAmount: money(line.openItem.openAmount).toString(),
                    originalAmount: money(line.openItem.originalAmount).toString(),
                    dueDate: line.openItem.dueDate,
                    itemType: line.openItem.itemType,
                    direction: line.openItem.direction,
                    status: line.openItem.status,
                    paymentBlocked: line.openItem.paymentBlocked,
                    document: line.openItem.document
                        ? {
                              id: line.openItem.document.id,
                              referenceNumber: line.openItem.document.referenceNumber,
                              documentType: line.openItem.document.documentType,
                              journalEntryId: line.openItem.document.journalEntryId,
                          }
                        : null,
                },
            })
            suppliers.set(line.supplierId, bucket)
        }

        return {
            ...header,
            supplierCount: suppliers.size,
            suppliers: [...suppliers.values()].map((row) => ({
                supplierId: row.supplierId,
                supplier: row.supplier,
                grossLiability: dec(row.grossLiability).toString(),
                creditApplied: dec(row.creditApplied).toString(),
                advanceApplied: dec(row.advanceApplied).toString(),
                discountAmount: dec(row.discountAmount).toString(),
                netDisbursement: dec(row.netDisbursement).toString(),
                lines: row.lines,
            })),
            lines: proposal.lines.map((line) => ({
                id: line.id,
                supplierId: line.supplierId,
                supplier: line.supplier,
                openItemId: line.openItemId,
                lineRole: line.lineRole,
                proposedAmount: money(line.proposedAmount).toString(),
                discountAmount: money(line.discountAmount).toString(),
                withholdingAmount: money(line.withholdingAmount).toString(),
                netPayAmount: money(line.netPayAmount).toString(),
                included: line.included,
                reservationStatus: line.reservationStatus,
            })),
        }
    }
}
