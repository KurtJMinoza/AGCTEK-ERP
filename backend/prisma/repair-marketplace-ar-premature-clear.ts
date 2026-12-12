import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { AppModule } from '../src/app.module'
import { PrismaService } from '../src/prisma/prisma.service'
import { FicoAccountsReceivableService } from '../src/fico/fico-accounts-receivable.service'

/**
 * Controlled remediation for marketplace AR items cleared by an ordinary
 * customer collection before an actual marketplace payout. Preview is the
 * default. Execution uses the existing FICO payment reversal workflow; this
 * script never edits posted journals or AR balances directly.
 *
 * Usage:
 *   npx ts-node --project prisma/tsconfig.seed.json prisma/repair-marketplace-ar-premature-clear.ts EPT-000025
 *   npx ts-node --project prisma/tsconfig.seed.json prisma/repair-marketplace-ar-premature-clear.ts EPT-000025 --execute --reason "Incorrect ordinary collection; no marketplace payout was received"
 */
async function main() {
    const [transactionNumber, ...flags] = process.argv.slice(2)
    const execute = flags.includes('--execute')
    const reasonIndex = flags.indexOf('--reason')
    const reason = reasonIndex >= 0 ? flags[reasonIndex + 1]?.trim() : ''
    if (!transactionNumber || (execute && (!reason || reason.length < 10))) {
        throw new Error('Provide a transaction number; execution also requires --reason with at least 10 characters.')
    }

    const app = await NestFactory.createApplicationContext(AppModule, { logger: false })
    try {
        const prisma = app.get(PrismaService)
        const ar = app.get(FicoAccountsReceivableService, { strict: false })
        const transaction = await prisma.sdExtPlatformTransaction.findUnique({
            where: { transactionNumber },
            include: {
                salesSource: { select: { code: true } },
                ficoArDocument: {
                    include: {
                        openItem: {
                            include: {
                                paymentAllocations: {
                                    where: { status: { not: 'REVERSED' } },
                                    include: {
                                        payment: {
                                            select: {
                                                id: true,
                                                paymentNumber: true,
                                                paymentMethodCode: true,
                                                paymentReference: true,
                                                status: true,
                                                companyId: true,
                                                createdBy: true,
                                                allocations: { select: { openItemId: true, status: true } },
                                            },
                                        },
                                    },
                                },
                                debitClearingLines: { where: { status: 'CLEARED' }, select: { id: true } },
                                creditClearingLines: { where: { status: 'CLEARED' }, select: { id: true } },
                            },
                        },
                    },
                },
                marketplaceSettlementAllocations: {
                    include: { settlement: { select: { status: true, journalEntryId: true } } },
                },
            },
        })
        if (!transaction) throw new Error(`External platform transaction ${transactionNumber} was not found.`)
        const item = transaction.ficoArDocument?.openItem
        if (!item) throw new Error('The transaction has no FICO AR open item to repair.')
        const postedSettlements = transaction.marketplaceSettlementAllocations.filter(
            (row) => row.settlement.status === 'POSTED' && row.settlement.journalEntryId,
        )
        if (postedSettlements.length) throw new Error('A posted marketplace settlement exists; do not reverse collections with this repair command.')

        const ordinary = item.paymentAllocations.filter(
            (allocation) => allocation.payment.status === 'POSTED' && allocation.payment.paymentMethodCode !== 'MARKETPLACE_SETTLEMENT',
        )
        if (!ordinary.length) {
            if (item.status === 'OPEN' && Number(item.openAmount) === Number(item.originalAmount)) {
                console.log(JSON.stringify({ transactionNumber, mode: execute ? 'EXECUTE' : 'PREVIEW', result: 'No repair required; marketplace AR is fully open.' }, null, 2))
                return
            }
            throw new Error('No active ordinary customer collection is clearing this marketplace receivable.')
        }
        if (item.debitClearingLines.length || item.creditClearingLines.length) {
            throw new Error('AR clearing lines exist; reverse or reconcile those through the FICO clearing workflow before using this repair.')
        }
        const marketplaceAllocationTotal = item.paymentAllocations
            .filter((allocation) => allocation.payment.paymentMethodCode === 'MARKETPLACE_SETTLEMENT')
            .reduce((sum, allocation) => sum + Number(allocation.amount), 0)
        if (marketplaceAllocationTotal > 0) {
            throw new Error('Marketplace settlement payment allocations already exist; use settlement reversal instead.')
        }
        for (const allocation of ordinary) {
            const payment = allocation.payment
            if (payment.allocations.some((row) => row.status !== 'REVERSED' && row.openItemId !== item.id)) {
                throw new Error(`Collection ${payment.paymentNumber} also applies to another AR item. Review and reverse it through FICO manually.`)
            }
        }

        const summary = {
            transactionNumber,
            salesSource: transaction.salesSource.code,
            settlementStatus: transaction.settlementStatus,
            arStatus: item.status,
            originalAmount: item.originalAmount.toString(),
            settledAmount: item.settledAmount.toString(),
            openAmount: item.openAmount.toString(),
            reversals: ordinary.map(({ payment, amount }) => ({
                paymentNumber: payment.paymentNumber,
                paymentReference: payment.paymentReference,
                amount: amount.toString(),
            })),
            mode: execute ? 'EXECUTE' : 'PREVIEW',
        }
        console.log(JSON.stringify(summary, null, 2))
        if (!execute) return

        const completed: Array<{ paymentNumber: string; reversalJournalEntryId?: string | null }> = []
        for (const { payment } of ordinary) {
            const actorId = payment.createdBy
            if (!actorId) throw new Error(`Collection ${payment.paymentNumber} has no recorded actor; use the authorized FICO workflow.`)
            const actor = await prisma.user.findUnique({
                where: { id: actorId },
                select: { id: true, role: true },
            })
            if (!actor) throw new Error(`Recorded collection user ${actorId} no longer exists; use an authenticated FICO administrator session.`)
            const result = await ar.reversePayment(
                payment.id,
                {
                    companyId: transaction.companyId,
                    reason,
                    postingDate: new Date().toISOString(),
                },
                actor as never,
            )
            completed.push({
                paymentNumber: payment.paymentNumber,
                reversalJournalEntryId: result.reversalJournalEntryId ?? null,
            })
        }
        console.log(JSON.stringify({ transactionNumber, status: 'REPAIRED', completed }, null, 2))
    } finally {
        await app.close()
    }
}

void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
})
