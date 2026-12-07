import { GoodsIssueOrchestrationService } from './goods-issue-orchestration.service'

describe('GoodsIssueOrchestrationService', () => {
    type MockIssue = {
        id: string
        packageId: string
        companyId: string
        warehouseId: string
        status: string
        lines: Array<{ materialId: string; quantity: number }>
    }

    const setup = (status = 'READY_FOR_DISPATCH') => {
        const pkg = {
            id: 'pkg-1',
            status,
            companyId: 'co-1',
            warehouseId: 'wh-1',
            items: [{ materialId: 'mat-1', scannedQty: 1 }],
        }
        let posted: MockIssue | null = null
        const prisma = {
            wmPackage: {
                findUnique: jest.fn(async () => pkg),
                updateMany: jest.fn(async () => ({ count: 1 })),
            },
            mmGoodsIssue: {
                findFirst: jest.fn(async () => posted),
            },
            $transaction: jest.fn(async (work: (tx: unknown) => unknown) =>
                work({ $queryRaw: jest.fn(async () => []) }),
            ),
        }
        const goodsIssues = {
            issueAndPostFromPackage: jest.fn(async () => {
                posted = {
                    id: 'gi-1',
                    packageId: 'pkg-1',
                    companyId: 'co-1',
                    warehouseId: 'wh-1',
                    status: 'POSTED',
                    lines: [{ materialId: 'mat-1', quantity: 1 }],
                }
                return posted
            }),
        }
        return {
            service: new GoodsIssueOrchestrationService(
                prisma as never,
                goodsIssues as never,
            ),
            prisma,
            goodsIssues,
        }
    }

    it('posts once for READY_FOR_DISPATCH and moves the package forward', async () => {
        const { service, goodsIssues, prisma } = setup()
        const result = await service.ensurePostedForPackage('pkg-1')

        expect(result).toMatchObject({ reused: false, issue: { id: 'gi-1' } })
        expect(goodsIssues.issueAndPostFromPackage).toHaveBeenCalledTimes(1)
        expect(prisma.wmPackage.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'pkg-1', status: { in: ['SEALED', 'READY_FOR_DISPATCH'] } },
            }),
        )
    })

    it('reuses a posted package GI without executing MM again', async () => {
        const { service, goodsIssues } = setup()
        await service.ensurePostedForPackage('pkg-1')
        const result = await service.ensurePostedForPackage('pkg-1')

        expect(result.reused).toBe(true)
        expect(goodsIssues.issueAndPostFromPackage).toHaveBeenCalledTimes(1)
    })

    it('performs controlled GI recovery for a DISPATCHED package with no posted GI', async () => {
        const { service, goodsIssues } = setup('DISPATCHED')

        const result = await service.ensurePostedForPackage('pkg-1')

        expect(result).toMatchObject({ reused: false, issue: { id: 'gi-1' } })
        expect(goodsIssues.issueAndPostFromPackage).toHaveBeenCalledTimes(1)
    })

    it('serializes concurrent pickup requests so MM executes once', async () => {
        const { service, goodsIssues } = setup()

        const results = await Promise.all([
            service.ensurePostedForPackage('pkg-1'),
            service.ensurePostedForPackage('pkg-1'),
        ])

        expect(goodsIssues.issueAndPostFromPackage).toHaveBeenCalledTimes(1)
        expect(results.map((result) => result.issue.id)).toEqual(['gi-1', 'gi-1'])
    })
})
