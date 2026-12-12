import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import {
    assertPosBusinessDateNotFuture,
    parsePosBusinessDate,
} from './pos-business-date'

const round2 = (value: number) =>
    Math.round((value + Number.EPSILON) * 100) / 100

export type PosSessionCollections = {
    /** Amount applied per tender method (includes pending and receivable). */
    byMethod: Record<string, number>
    cashCollected: number
    cashChange: number
    tenderCount: number
    /** Amounts that are confirmed received (Paid / Authorized status). */
    collected: Record<string, number>
    /** Amounts still pending verification (GCash, bank transfer, cheque). */
    pending: Record<string, number>
    /** Salary-loan receivables (AUTHORIZED / RECEIVABLE status). */
    receivable: Record<string, number>
    /** Net per method (collected − refunds). */
    net: Record<string, number>
    /** Total collected (sum of `collected`). */
    totalCollected: number
    /** Total pending. */
    totalPending: number
    /** Total receivable. */
    totalReceivable: number
    /** Total refunded in this shift. */
    totalRefunded: number
    /** Cash from initial POS sales (not from subsequent collections). */
    initialSaleCash: number
    /** Cash from subsequent receivable collections. */
    collectionCash: number
}

/**
 * Cashier shift (POS register session).
 *
 * The shift owns the opening float and the closing reconciliation; the
 * collections themselves are derived from the tenders collected during the
 * shift, so a tender row is the single source of truth for the money.
 */
@Injectable()
export class PosSessionService {
    constructor(private prisma: PrismaService) {}

    async open(dto: {
        companyId: string
        branchId: string
        terminalCode: string
        cashierUserId: string
        openingCash?: number
        businessDate?: string
        businessDateReason?: string
        notes?: string
    }) {
        const terminalCode = dto.terminalCode.trim()
        const existing = await this.prisma.sdPosSession.findFirst({
            where: {
                companyId: dto.companyId,
                branchId: dto.branchId,
                terminalCode,
                status: 'OPEN',
            },
        })
        if (existing) {
            throw new ConflictException(
                `Register ${terminalCode} already has an open shift (${existing.openedAt.toISOString()}).`,
            )
        }
        const businessDate = parsePosBusinessDate(dto.businessDate)
        if (businessDate) {
            assertPosBusinessDateNotFuture(businessDate)
            if (!dto.businessDateReason?.trim()) {
                throw new BadRequestException(
                    'A reason is required when opening a shift with a business date override.',
                )
            }
        }
        return this.prisma.sdPosSession.create({
            data: {
                companyId: dto.companyId,
                branchId: dto.branchId,
                terminalCode,
                cashierUserId: dto.cashierUserId,
                openingCash: round2(dto.openingCash ?? 0),
                status: 'OPEN',
                notes: dto.notes?.trim() || null,
                businessDate,
                businessDateReason: businessDate
                    ? dto.businessDateReason!.trim()
                    : null,
                businessDateSetBy: businessDate ? dto.cashierUserId : null,
                businessDateSetAt: businessDate ? new Date() : null,
            },
        })
    }

    /**
     * Cashier may set/clear the business date used by new checkouts in this
     * open shift (backdating forgotten sales). Does not rewrite posted receipts.
     */
    async setBusinessDate(
        sessionId: string,
        dto: {
            businessDate?: string | null
            reason: string
            setBy?: string
        },
    ) {
        const session = await this.requireOpen(sessionId)
        const reason = dto.reason?.trim()
        if (!reason) {
            throw new BadRequestException(
                'A reason is required to change the POS business date.',
            )
        }
        const clear =
            dto.businessDate === null ||
            dto.businessDate === undefined ||
            String(dto.businessDate).trim() === ''
        if (clear) {
            return this.prisma.sdPosSession.update({
                where: { id: session.id },
                data: {
                    businessDate: null,
                    businessDateReason: reason,
                    businessDateSetBy: dto.setBy?.trim() || session.cashierUserId,
                    businessDateSetAt: new Date(),
                },
            })
        }
        const businessDate = parsePosBusinessDate(dto.businessDate)
        if (!businessDate) {
            throw new BadRequestException('Invalid business date.')
        }
        assertPosBusinessDateNotFuture(businessDate)
        return this.prisma.sdPosSession.update({
            where: { id: session.id },
            data: {
                businessDate,
                businessDateReason: reason,
                businessDateSetBy: dto.setBy?.trim() || session.cashierUserId,
                businessDateSetAt: new Date(),
            },
        })
    }

    /**
     * The open shift of a register, opened on demand. The terminal sells
     * without a shift ceremony: the float starts at 0 and the cashier can
     * still close the shift at the end of the day.
     */
    async ensureOpen(args: {
        companyId: string
        branchId: string
        terminalCode: string
        cashierUserId: string
    }) {
        const terminalCode = args.terminalCode.trim() || 'POS-01'
        const existing = await this.prisma.sdPosSession.findFirst({
            where: {
                companyId: args.companyId,
                branchId: args.branchId,
                terminalCode,
                status: 'OPEN',
            },
            orderBy: { openedAt: 'desc' },
        })
        if (existing) return existing
        return this.prisma.sdPosSession.create({
            data: {
                companyId: args.companyId,
                branchId: args.branchId,
                terminalCode,
                cashierUserId: args.cashierUserId,
                openingCash: 0,
                status: 'OPEN',
            },
        })
    }

    async current(companyId: string, branchId?: string, terminalCode?: string) {
        return this.prisma.sdPosSession.findFirst({
            where: {
                companyId,
                status: 'OPEN',
                ...(branchId ? { branchId } : {}),
                ...(terminalCode ? { terminalCode } : {}),
            },
            orderBy: { openedAt: 'desc' },
        })
    }

    async requireOpen(sessionId: string) {
        const session = await this.prisma.sdPosSession.findUnique({
            where: { id: sessionId },
        })
        if (!session) throw new NotFoundException('Cashier shift not found')
        if (session.status !== 'OPEN') {
            throw new BadRequestException('The cashier shift is already closed.')
        }
        return session
    }

    async list(
        companyId: string,
        filter: { branchId?: string; status?: string } = {},
    ) {
        return this.prisma.sdPosSession.findMany({
            where: {
                companyId,
                ...(filter.branchId ? { branchId: filter.branchId } : {}),
                ...(filter.status ? { status: filter.status } : {}),
            },
            orderBy: { openedAt: 'desc' },
            take: 100,
        })
    }

    /** Money collected during the shift, per tender method. */
    async collections(sessionId: string): Promise<PosSessionCollections> {
        const payments = await this.prisma.sdSalesOrderPayment.findMany({
            where: { posSessionId: sessionId },
            select: {
                paymentMethod: true,
                amount: true,
                tenderAmount: true,
                changeAmount: true,
                status: true,
                verificationStatus: true,
                collectionId: true,
            },
        })

        const byMethod: Record<string, number> = {}
        const collected: Record<string, number> = {}
        const pending: Record<string, number> = {}
        const receivable: Record<string, number> = {}
        const refunded: Record<string, number> = {}
        let cashCollected = 0
        let cashChange = 0
        let initialSaleCash = 0
        let collectionCash = 0

        for (const payment of payments) {
            const method = payment.paymentMethod
            const amount = Number(payment.amount)
            const status = payment.status
            const verification = payment.verificationStatus
            const isCollection = Boolean(payment.collectionId)

            if (['Cancelled', 'Failed', 'Corrected'].includes(status)) continue

            if (status === 'Refunded') {
                refunded[method] = round2((refunded[method] ?? 0) + amount)
                continue
            }

            byMethod[method] = round2((byMethod[method] ?? 0) + amount)

            if (method === 'CASH') {
                cashCollected = round2(
                    cashCollected + Number(payment.tenderAmount),
                )
                cashChange = round2(cashChange + Number(payment.changeAmount))
                if (isCollection) {
                    collectionCash = round2(collectionCash + Number(payment.tenderAmount))
                } else {
                    initialSaleCash = round2(initialSaleCash + Number(payment.tenderAmount))
                }
            }

            if (
                verification === 'RECEIVABLE' ||
                method === 'SALARY_LOAN' ||
                status === 'Unpaid'
            ) {
                receivable[method] = round2((receivable[method] ?? 0) + amount)
            } else if (verification === 'PENDING') {
                pending[method] = round2((pending[method] ?? 0) + amount)
            } else {
                collected[method] = round2((collected[method] ?? 0) + amount)
            }
        }

        const sumValues = (obj: Record<string, number>) =>
            round2(Object.values(obj).reduce((s, v) => s + v, 0))
        const totalRefunded = sumValues(refunded)

        // Net per method = collected + pending + receivable − refunded
        const net: Record<string, number> = {}
        const allMethods = new Set([
            ...Object.keys(byMethod),
            ...Object.keys(refunded),
        ])
        for (const method of allMethods) {
            net[method] = round2(
                (byMethod[method] ?? 0) - (refunded[method] ?? 0),
            )
        }

        return {
            byMethod,
            cashCollected,
            cashChange,
            tenderCount: payments.filter(
                (p) => !['Cancelled', 'Failed', 'Corrected'].includes(p.status),
            ).length,
            collected,
            pending,
            receivable,
            net,
            totalCollected: sumValues(collected),
            totalPending: sumValues(pending),
            totalReceivable: sumValues(receivable),
            totalRefunded,
            initialSaleCash,
            collectionCash,
        }
    }

    /** Close the shift: compare the counted cash with the expected cash. */
    async close(
        id: string,
        dto: { countedCash: number; notes?: string; closedBy?: string },
    ) {
        const session = await this.prisma.sdPosSession.findUnique({
            where: { id },
        })
        if (!session) throw new NotFoundException('Cashier shift not found')
        if (session.status === 'CLOSED') return session

        const collections = await this.collections(id)
        const expectedCash = round2(
            Number(session.openingCash) +
                collections.cashCollected -
                collections.cashChange,
        )
        const countedCash = round2(dto.countedCash)
        const varianceCash = round2(countedCash - expectedCash)

        return this.prisma.sdPosSession.update({
            where: { id },
            data: {
                status: 'CLOSED',
                closedAt: new Date(),
                closedBy: dto.closedBy?.trim() || null,
                expectedCash,
                countedCash,
                varianceCash,
                notes: dto.notes?.trim() || null,
            },
        })
    }
}
