import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
    Optional,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { GoodsIssueService } from './goods-issue.service'
import { PackingService } from '../warehouse/packing/packing.service'

type PackageIssueOptions = { createdBy?: string }

type PostedGoodsIssue = Prisma.MmGoodsIssueGetPayload<{
    include: { lines: true }
}>

export type GoodsIssueOrchestrationResult = {
    issue: PostedGoodsIssue
    reused: boolean
}

/**
 * Single entry point for package Goods Issue execution from warehouse/SCM
 * hand-off flows. MM remains the owner of the physical posting; callers only
 * receive a verified posted document and never manipulate inventory directly.
 */
@Injectable()
export class GoodsIssueOrchestrationService {
    private readonly inProcessLocks = new Map<string, Promise<unknown>>()

    constructor(
        private readonly prisma: PrismaService,
        private readonly goodsIssues: GoodsIssueService,
        @Optional() private readonly packing?: PackingService,
    ) {}

    async ensurePostedForPackage(
        packageId: string,
        options: PackageIssueOptions = {},
    ): Promise<GoodsIssueOrchestrationResult> {
        return this.withPackageLock(packageId, async () =>
            this.prisma.$transaction(async (tx) => {
                // All application instances use this same PostgreSQL advisory
                // lock key. The actual MM work is delegated to the canonical
                // GoodsIssueService below, while the lock serializes retries
                // that arrive from SCM and External Platform simultaneously.
                if (typeof tx.$queryRaw === 'function') {
                    await tx.$queryRaw`
                        SELECT pg_advisory_xact_lock(
                            hashtext(${`mm-goods-issue:${packageId}`})
                        ) IS NULL AS locked
                    `
                }

                const pkg = await this.prisma.wmPackage.findUnique({
                    where: { id: packageId },
                    select: {
                        id: true,
                        status: true,
                        companyId: true,
                        warehouseId: true,
                        items: {
                            select: { materialId: true, scannedQty: true },
                        },
                    },
                })
                if (!pkg) throw new NotFoundException('Package not found')
                if (!pkg.companyId) {
                    throw new BadRequestException(
                        'Package must belong to a company before Goods Issue.',
                    )
                }

                const posted = await this.findPosted(packageId)
                if (posted) {
                    this.assertPostedMatchesPackage(posted, pkg)
                    return { issue: posted, reused: true }
                }

                if (pkg.status === 'CANCELLED') {
                    throw new BadRequestException(
                        'Cannot post Goods Issue for a CANCELLED package.',
                    )
                }
                if (pkg.status === 'DISPATCHED') {
                    // Controlled legacy recovery: the canonical MM validator
                    // explicitly accepts DISPATCHED packages for this exact
                    // historical inconsistency. Keep the package state as-is,
                    // post one GI under the package lock, then let the normal
                    // idempotent dispatch call repair only missing SCM links.
                }
                if (!['SEALED', 'READY_FOR_DISPATCH', 'DISPATCHED'].includes(pkg.status)) {
                    throw new BadRequestException(
                        `Package must be READY_FOR_DISPATCH or SEALED before Goods Issue. Current: ${pkg.status}`,
                    )
                }

                if (pkg.status === 'SEALED' && this.packing) {
                    // Reuse the MM packing transition and its logistics/content
                    // validation before issuing stock from a sealed package.
                    await this.packing.markReadyForDispatch(packageId)
                }

                const issue = await this.goodsIssues.issueAndPostFromPackage(
                    packageId,
                    options,
                )
                if (issue.status !== 'POSTED') {
                    throw new ConflictException(
                        'Goods Issue execution did not produce a POSTED document. Retry through MM reconciliation.',
                    )
                }

                const verified = await this.findPosted(packageId)
                if (!verified) {
                    throw new ConflictException(
                        'Goods Issue was not visible as POSTED after execution. Retry through MM reconciliation.',
                    )
                }
                this.assertPostedMatchesPackage(verified, pkg)

                if (this.packing) {
                    // The existing MM dispatch operation is idempotent and
                    // repairs the SCM package link when historical data needs it.
                    await this.packing.dispatch(packageId)
                } else {
                    // Test-only fallback for isolated unit tests that do not
                    // construct the full MM packing dependency graph.
                    await this.prisma.wmPackage.updateMany({
                        where: {
                            id: packageId,
                            status: { in: ['SEALED', 'READY_FOR_DISPATCH'] },
                        },
                        data: { status: 'DISPATCHED' },
                    })
                }

                return { issue: verified, reused: false }
            }),
        )
    }

    private async findPosted(packageId: string) {
        return this.prisma.mmGoodsIssue.findFirst({
            where: { packageId, status: 'POSTED' },
            include: { lines: true },
            orderBy: { createdAt: 'asc' },
        })
    }

    private assertPostedMatchesPackage(
        issue: PostedGoodsIssue,
        pkg: {
            id: string
            companyId: string | null
            warehouseId: string
            items: Array<{ materialId: string; scannedQty: Prisma.Decimal }>
        },
    ) {
        if (
            issue.packageId !== pkg.id ||
            issue.companyId !== pkg.companyId ||
            issue.warehouseId !== pkg.warehouseId
        ) {
            throw new ConflictException(
                'Posted Goods Issue does not match the package company, warehouse, or package reference.',
            )
        }

        const expected = new Map<string, number>()
        for (const item of pkg.items) {
            expected.set(
                item.materialId,
                (expected.get(item.materialId) ?? 0) + Number(item.scannedQty),
            )
        }
        const actual = new Map<string, number>()
        for (const line of issue.lines) {
            actual.set(
                line.materialId,
                (actual.get(line.materialId) ?? 0) + Number(line.quantity),
            )
        }
        if (
            expected.size !== actual.size ||
            [...expected].some(
                ([materialId, quantity]) =>
                    Math.abs((actual.get(materialId) ?? 0) - quantity) > 0.000001,
            )
        ) {
            throw new ConflictException(
                'Posted Goods Issue lines do not match the package material quantities.',
            )
        }
    }

    private async withPackageLock<T>(packageId: string, work: () => Promise<T>) {
        const previous = this.inProcessLocks.get(packageId) ?? Promise.resolve()
        const current = previous.catch(() => undefined).then(work)
        this.inProcessLocks.set(packageId, current)
        try {
            return await current
        } finally {
            if (this.inProcessLocks.get(packageId) === current) {
                this.inProcessLocks.delete(packageId)
            }
        }
    }
}
