import type { Prisma } from '@prisma/client'
import { RESELLER_CODE_PREFIX } from './reseller.constants'

/** `RSL-000001`. The sequence lives on `crm_reseller_code_counters`, not on the latest code. */
export function formatResellerCode(value: number): string {
    return `${RESELLER_CODE_PREFIX}${String(value).padStart(6, '0')}`
}

/**
 * Next reseller code for a company. The counter row is locked by the UPDATE inside the
 * caller's transaction, so two approvals cannot take the same number. A unique-constraint
 * retry inside a Postgres transaction cannot work: the failed statement aborts the transaction.
 */
export async function allocateResellerCode(
    tx: Prisma.TransactionClient,
    companyId: string,
): Promise<string> {
    await tx.$executeRaw`
        INSERT INTO "crm_reseller_code_counters" ("companyId", "lastValue")
        VALUES (${companyId}, 0)
        ON CONFLICT ("companyId") DO NOTHING
    `
    const row = await tx.crmResellerCodeCounter.update({
        where: { companyId },
        data: { lastValue: { increment: 1 } },
        select: { lastValue: true },
    })
    return formatResellerCode(row.lastValue)
}
