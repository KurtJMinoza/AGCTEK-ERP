/**
 * Idempotently add a dedicated marketplace fee expense account to AGCTEK's
 * existing active chart and enable it for company posting. The account code is
 * allocated from the next available slot in the chart's OPEX range.
 *
 * Run from backend/: npm run prisma:seed-marketplace-fee-gl
 */
import { Prisma, PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()
const ACTOR = 'seed-marketplace-fee-gl'
const COMPANY_NAME = 'AGCTEK Corporation'
const ACCOUNT_NAME = 'Marketplace Fees and Commissions Expense'
const ACCOUNT_DESCRIPTION =
    'Marketplace commissions, transaction fees, service fees, and similar selling costs.'
const ACCOUNT_GROUP_CODE = 'OPEX'
const ACCOUNT_CODE_STEP = 10

async function seedMarketplaceFeeAccount() {
    const company = await prisma.company.findFirst({
        where: { name: COMPANY_NAME },
        select: {
            id: true,
            name: true,
            ficoCompanyAccountingSettings: {
                select: {
                    status: true,
                    chartOfAccountsId: true,
                    chartOfAccounts: {
                        select: {
                            id: true,
                            code: true,
                            status: true,
                            accountCodeLength: true,
                        },
                    },
                },
            },
        },
    })
    if (!company) throw new Error(`Company ${COMPANY_NAME} was not found.`)

    const settings = company.ficoCompanyAccountingSettings
    const chart = settings?.chartOfAccounts
    if (!settings?.chartOfAccountsId || !chart || settings.status !== 'ACTIVE' || chart.status !== 'ACTIVE') {
        throw new Error(`${COMPANY_NAME} must have active FICO settings and an active chart of accounts.`)
    }

    const group = await prisma.ficoGlAccountGroup.findFirst({
        where: {
            chartOfAccountsId: chart.id,
            code: ACCOUNT_GROUP_CODE,
            category: 'EXPENSE',
            status: 'ACTIVE',
        },
        select: { id: true, rangeFrom: true, rangeTo: true },
    })
    if (!group) {
        throw new Error(`Active expense account group ${ACCOUNT_GROUP_CODE} is missing from ${chart.code}.`)
    }
    if (!group.rangeFrom || !group.rangeTo) {
        throw new Error(`Account group ${ACCOUNT_GROUP_CODE} must define an account-code range.`)
    }
    const accountCodeLength = chart.accountCodeLength
    if (!accountCodeLength || accountCodeLength < 1) {
        throw new Error(`${chart.code} must define a valid account-code length.`)
    }

    const existingByName = await prisma.ficoGlAccount.findFirst({
        where: { chartOfAccountsId: chart.id, accountName: ACCOUNT_NAME },
        select: {
            id: true,
            accountCode: true,
            accountName: true,
            accountType: true,
            accountGroupId: true,
            status: true,
            isPostingAccount: true,
            allowAutomaticPosting: true,
        },
    })

    const existingByCode = await prisma.ficoGlAccount.findMany({
        where: { chartOfAccountsId: chart.id, accountGroupId: group.id },
        select: { accountCode: true },
        orderBy: { accountCode: 'asc' },
    })

    const createdOrExisting = await prisma.$transaction(async (tx) => {
        let account = existingByName
        if (account) {
            if (
                account.accountType !== 'EXPENSE' ||
                account.accountGroupId !== group.id ||
                account.status !== 'ACTIVE' ||
                !account.isPostingAccount ||
                !account.allowAutomaticPosting
            ) {
                throw new Error(`Existing ${ACCOUNT_NAME} is not an active, posting-enabled OPEX account.`)
            }
        } else {
            const numericCodes = existingByCode
                .map(({ accountCode }) => Number(accountCode))
                .filter(Number.isSafeInteger)
            const nextCodeValue = numericCodes.length
                ? Math.max(...numericCodes) + ACCOUNT_CODE_STEP
                : Number(group.rangeFrom)
            const maxCode = Number(group.rangeTo)
            let accountCodeValue = nextCodeValue
            while (
                accountCodeValue <= maxCode &&
                await tx.ficoGlAccount.findUnique({
                    where: {
                        chartOfAccountsId_accountCode: {
                            chartOfAccountsId: chart.id,
                            accountCode: String(accountCodeValue).padStart(accountCodeLength, '0'),
                        },
                    },
                    select: { id: true },
                })
            ) {
                accountCodeValue += ACCOUNT_CODE_STEP
            }
            if (accountCodeValue > maxCode) {
                throw new Error(`No account-code slot remains in the ${ACCOUNT_GROUP_CODE} range.`)
            }

            const accountCode = String(accountCodeValue).padStart(accountCodeLength, '0')
            account = await tx.ficoGlAccount.create({
                data: {
                    chartOfAccountsId: chart.id,
                    accountGroupId: group.id,
                    accountCode,
                    accountName: ACCOUNT_NAME,
                    description: ACCOUNT_DESCRIPTION,
                    accountType: 'EXPENSE',
                    normalBalance: 'DEBIT',
                    isPostingAccount: true,
                    allowManualPosting: true,
                    allowAutomaticPosting: true,
                    isReconciliationAccount: false,
                    openItemManagement: false,
                    status: 'ACTIVE',
                    createdBy: ACTOR,
                    updatedBy: ACTOR,
                },
                select: {
                    id: true,
                    accountCode: true,
                    accountName: true,
                    accountType: true,
                    accountGroupId: true,
                    status: true,
                    isPostingAccount: true,
                    allowAutomaticPosting: true,
                },
            })
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId: company.id,
                    actorId: ACTOR,
                    action: 'GL_ACCOUNT_CREATE',
                    entityType: 'FicoGlAccount',
                    entityId: account.id,
                    newValues: {
                        chartOfAccountsId: chart.id,
                        accountGroupId: group.id,
                        accountCode,
                        accountName: ACCOUNT_NAME,
                        accountType: 'EXPENSE',
                        normalBalance: 'DEBIT',
                        status: 'ACTIVE',
                        allowAutomaticPosting: true,
                    } satisfies Prisma.InputJsonObject,
                },
            })
        }

        const assignment = await tx.ficoCompanyGlAccount.findUnique({
            where: { companyId_glAccountId: { companyId: company.id, glAccountId: account.id } },
        })
        if (!assignment || !assignment.postingEnabled) {
            const saved = await tx.ficoCompanyGlAccount.upsert({
                where: { companyId_glAccountId: { companyId: company.id, glAccountId: account.id } },
                create: {
                    companyId: company.id,
                    glAccountId: account.id,
                    postingEnabled: true,
                    manualPostingBlocked: false,
                    createdBy: ACTOR,
                    updatedBy: ACTOR,
                },
                update: { postingEnabled: true, updatedBy: ACTOR },
            })
            await tx.ficoAccountingAuditLog.create({
                data: {
                    companyId: company.id,
                    actorId: ACTOR,
                    action: 'COMPANY_GL_ASSIGNMENT_UPSERT',
                    entityType: 'FicoCompanyGlAccount',
                    entityId: saved.id,
                    previousValues: assignment
                        ? ({ postingEnabled: assignment.postingEnabled } satisfies Prisma.InputJsonObject)
                        : undefined,
                    newValues: { glAccountId: account.id, postingEnabled: true },
                },
            })
        }

        return account
    })

    return {
        company: company.name,
        chart: chart.code,
        accountCode: createdOrExisting.accountCode,
        accountName: createdOrExisting.accountName,
        accountType: createdOrExisting.accountType,
        companyPostingEnabled: true,
    }
}

async function main() {
    try {
        const result = await seedMarketplaceFeeAccount()
        console.log('Marketplace fee G/L ready:', JSON.stringify(result, null, 2))
    } finally {
        await prisma.$disconnect()
    }
}

if (require.main === module) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : error)
        process.exitCode = 1
    })
}
