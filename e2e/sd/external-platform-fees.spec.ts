import { test, expect, type Page } from '@playwright/test'

type ApiResult<T = unknown> = {
    status: number
    data: T
}

type Session = {
    user?: { id?: string }
}

type SalesSource = {
    id: string
    code: string
    isActive: boolean
}

type Shop = {
    id: string
    salesSourceId: string
    companyId: string
    name: string
    code: string
    isActive: boolean
    company?: { name: string; code: string }
}

type Product = {
    id: string
    sku: string
    name: string
    isActive: boolean
}

type FeeRule = {
    code: string
    shopId?: string | null
    rate: string | number
    isActive: boolean
}

type FeeAccountOptions = {
    accounts: {
        BANK_CHARGES: Array<{ id: string; accountCode: string }>
    }
    marketplaceReceivable: {
        account: { id: string; accountCode: string } | null
        error: string | null
    } | null
}

async function signIn(page: Page) {
    const username = process.env.E2E_USERNAME || process.env.E2E_EMAIL
    const password = process.env.E2E_PASSWORD
    test.skip(!username || !password, 'Set E2E_USERNAME and E2E_PASSWORD')

    await page.goto('/sign-in')
    await page.getByRole('textbox', { name: /username/i }).fill(username!)
    await page.getByRole('textbox', { name: /password/i }).fill(password!)
    await page.getByRole('button', { name: /^sign in$/i }).click()
    await expect(page).not.toHaveURL(/sign-in/i, { timeout: 30_000 })
}

async function getUserId(page: Page) {
    const session = await page.evaluate(async () => {
        const response = await fetch('/api/auth/session')
        return (await response.json()) as Session
    })
    if (!session.user?.id)
        throw new Error('Authenticated session has no user id')
    return session.user.id
}

async function api<T>(
    page: Page,
    userId: string,
    path: string,
    init: { method?: string; body?: unknown } = {},
): Promise<ApiResult<T>> {
    const response = await page.evaluate(
        async ({ path, method, body, userId }) => {
            const result = await fetch(path, {
                method,
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-User-Id': userId,
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            })
            const text = await result.text()
            let data: unknown = text
            try {
                data = text ? JSON.parse(text) : null
            } catch {
                // Keep the raw response for a useful assertion message.
            }
            return { status: result.status, data }
        },
        { path, method: init.method ?? 'GET', body: init.body, userId },
    )
    return response as ApiResult<T>
}

test.describe('External platform fee propagation', () => {
    test('configured shop fee is saved, fetched, and applied to transaction preview', async ({
        page,
    }) => {
        await signIn(page)
        await page.goto('/modules/sd/ext-platform-sales')
        await expect(
            page.getByRole('heading', { name: /external platform sales/i }),
        ).toBeVisible({ timeout: 20_000 })

        const userId = await getUserId(page)
        const [sourcesResponse, shopsResponse, productsResponse] =
            await Promise.all([
                api<SalesSource[]>(
                    page,
                    userId,
                    '/api/v1/sd/ext-platform/sources',
                ),
                api<Shop[]>(page, userId, '/api/v1/sd/ext-platform/shops'),
                api<Product[]>(
                    page,
                    userId,
                    '/api/v1/sd/products?activeOnly=true&sku=RET-PRD-000001',
                ),
            ])

        expect(sourcesResponse.status).toBe(200)
        expect(shopsResponse.status).toBe(200)
        expect(productsResponse.status).toBe(200)

        const source = sourcesResponse.data.find(
            (item) => item.code === 'SHOPEE' && item.isActive,
        )
        const shop = shopsResponse.data.find(
            (item) => item.salesSourceId === source?.id && item.isActive,
        )
        const product = productsResponse.data[0]
        test.skip(
            !source || !shop || !product,
            'Shopee shop and sample product are required',
        )

        const accountsResponse = await api<FeeAccountOptions>(
            page,
            userId,
            `/api/v1/sd/ext-platform/fee-account-options?companyId=${shop!.companyId}&salesSourceId=${source!.id}&shopId=${shop!.id}`,
        )
        expect(accountsResponse.status).toBe(200)
        const feeExpense = accountsResponse.data.accounts.BANK_CHARGES[0]
        const marketplaceReceivable = accountsResponse.data.marketplaceReceivable?.account
        test.skip(
            !feeExpense || !marketplaceReceivable,
            'The company needs a posting-enabled fee expense and marketplace AR determination',
        )

        const code = `QA_E2E_${Date.now()}`
        const validFrom = new Date().toISOString().slice(0, 10)
        let saved = false

        try {
            const saveResponse = await api<{ data: FeeRule[] }>(
                page,
                userId,
                '/api/v1/sd/ext-platform/fee-rules/bulk',
                {
                    method: 'POST',
                    body: {
                        salesSourceId: source!.id,
                        shopId: shop!.id,
                        items: [
                            {
                                code,
                                name: 'QA marketplace commission',
                                classification: 'COMMISSION',
                                calculationMethod: 'PERCENTAGE',
                                calculationBasis: 'GROSS_SELLING_PRICE',
                                applicationScope: 'PER_ORDER',
                                rate: 5,
                                fixedAmount: 0,
                                taxTreatment: 'NONE',
                                taxRate: 0,
                                companyId: shop!.companyId,
                                glAccountId: feeExpense!.id,
                                glAccountCode: feeExpense!.accountCode,
                                offsetDeterminationKey: 'CUSTOMER_RECON',
                                recognitionPolicy: 'AT_SETTLEMENT',
                                recognitionMode: 'ESTIMATED',
                                settlementDeductible: true,
                                validFrom,
                                isActive: true,
                            },
                        ],
                    },
                },
            )
            expect(
                saveResponse.status,
                `Fee save failed: ${JSON.stringify(saveResponse.data)}`,
            ).toBe(200)
            saved = true

            const listResponse = await api<FeeRule[]>(
                page,
                userId,
                `/api/v1/sd/ext-platform/fee-rules?salesSourceId=${source!.id}&shopId=${shop!.id}`,
            )
            expect(listResponse.status).toBe(200)
            expect(
                listResponse.data.find((rule) => rule.code === code),
            ).toMatchObject({
                code,
                shopId: shop!.id,
                rate: '5',
                isActive: true,
            })

            const previewResponse = await api<{
                totals: { platformFees: number; expectedSettlement: number }
                feeBreakdown?: Array<{ code: string; estimatedAmount: number }>
            }>(page, userId, '/api/v1/sd/ext-platform/transactions/preview', {
                method: 'POST',
                body: {
                    companyId: shop!.companyId,
                    salesSourceId: source!.id,
                    shopId: shop!.id,
                    transactionDate: validFrom,
                    isCompanyInventory: false,
                    lines: [
                        { productId: product!.id, quantity: 1, discount: 0 },
                    ],
                },
            })
            expect(previewResponse.status).toBe(200)
            expect(previewResponse.data.totals.platformFees).toBeCloseTo(
                77.5,
                2,
            )
            expect(previewResponse.data.totals.expectedSettlement).toBeCloseTo(
                1472.5,
                2,
            )
            expect(previewResponse.data.feeBreakdown).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ code, estimatedAmount: 77.5 }),
                ]),
            )

            await page
                .getByRole('button', {
                    name: /add external platform transaction/i,
                })
                .click()
            const dialog = page.getByRole('dialog')
            await expect(dialog).toContainText(/platform fees/i)
        } finally {
            if (saved) {
                const cleanupResponse = await api(
                    page,
                    userId,
                    '/api/v1/sd/ext-platform/fee-rules/bulk',
                    {
                        method: 'POST',
                        body: {
                            salesSourceId: source!.id,
                            shopId: shop!.id,
                            items: [
                                {
                                    code,
                                    name: 'QA marketplace commission',
                                    classification: 'COMMISSION',
                                    calculationMethod: 'PERCENTAGE',
                                    calculationBasis: 'GROSS_SELLING_PRICE',
                                    applicationScope: 'PER_ORDER',
                                    rate: 5,
                                    fixedAmount: 0,
                                    taxTreatment: 'NONE',
                                    taxRate: 0,
                                    companyId: shop!.companyId,
                                    glAccountId: feeExpense!.id,
                                    glAccountCode: feeExpense!.accountCode,
                                    offsetDeterminationKey: 'CUSTOMER_RECON',
                                    recognitionPolicy: 'AT_SETTLEMENT',
                                    recognitionMode: 'ESTIMATED',
                                    settlementDeductible: true,
                                    validFrom,
                                    isActive: false,
                                },
                            ],
                        },
                    },
                )
                expect(cleanupResponse.status).toBe(200)
            }
        }
    })
})
