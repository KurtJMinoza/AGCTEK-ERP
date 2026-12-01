import {
    BadRequestException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import { Decimal } from '@prisma/client/runtime/library'
import type { AuthRequestUser } from '../auth/auth.decorator'
import { PrismaService } from '../prisma/prisma.service'
import type {
    FicoArCollectionProposalQueryDto,
    GenerateFicoArCollectionProposalDto,
    UpdateFicoArCollectionProposalDto,
} from './dto/fico-accounts-receivable.dto'
import { FicoCompanyAccessService } from './fico-company-access.service'

type Actor = AuthRequestUser | undefined

function day(value: string | Date) {
    const date = typeof value === 'string' ? new Date(value) : value
    return new Date(
        Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    )
}

function money(value: Decimal | number | string | null | undefined) {
    if (value instanceof Decimal) return value
    return new Decimal(value ?? 0)
}

function overdueDays(asOf: Date, dueDate: Date | null | undefined) {
    if (!dueDate) return 0
    const due = day(dueDate)
    const asOfDay = day(asOf)
    const diff = Math.floor(
        (asOfDay.getTime() - due.getTime()) / (24 * 60 * 60 * 1000),
    )
    return diff > 0 ? diff : 0
}

function matchesAgingBucket(days: number, bucket?: string | null) {
    if (!bucket) return true
    if (bucket === 'CURRENT') return days === 0
    if (bucket === '1_30') return days >= 1 && days <= 30
    if (bucket === '31_60') return days >= 31 && days <= 60
    if (bucket === '61_90') return days >= 61 && days <= 90
    if (bucket === 'OVER_90') return days > 90
    return true
}

@Injectable()
export class FicoArCollectionProposalService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
    ) {}

    async list(query: FicoArCollectionProposalQueryDto, user: Actor) {
        await this.access.assertAccess(user, query.companyId)
        const page = Math.max(1, query.page ?? 1)
        const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 25))
        const where = {
            companyId: query.companyId,
            ...(query.customerId ? { customerId: query.customerId } : {}),
            ...(query.status ? { status: query.status } : {}),
        }
        const [total, rows] = await Promise.all([
            this.prisma.ficoArCollectionProposal.count({ where }),
            this.prisma.ficoArCollectionProposal.findMany({
                where,
                include: {
                    customer: {
                        select: {
                            id: true,
                            customerNumber: true,
                            companyName: true,
                            contactName: true,
                        },
                    },
                    lines: {
                        include: {
                            openItem: {
                                select: {
                                    id: true,
                                    openAmount: true,
                                    originalAmount: true,
                                    dueDate: true,
                                    status: true,
                                    document: {
                                        select: {
                                            id: true,
                                            referenceNumber: true,
                                            documentType: true,
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
                orderBy: [{ createdAt: 'desc' }],
                skip: (page - 1) * pageSize,
                take: pageSize,
            }),
        ])
        const mapped = []
        for (const row of rows) {
            mapped.push(await this.hydrateProposal(row))
        }
        return {
            page,
            pageSize,
            total,
            totalPages: Math.max(1, Math.ceil(total / pageSize)),
            rows: mapped,
        }
    }

    async get(id: string, companyId: string, user: Actor) {
        await this.access.assertAccess(user, companyId)
        const row = await this.prisma.ficoArCollectionProposal.findFirst({
            where: { id, companyId },
            include: {
                customer: {
                    select: {
                        id: true,
                        customerNumber: true,
                        companyName: true,
                        contactName: true,
                    },
                },
                lines: {
                    include: {
                        openItem: {
                            select: {
                                id: true,
                                openAmount: true,
                                originalAmount: true,
                                dueDate: true,
                                status: true,
                                document: {
                                    select: {
                                        id: true,
                                        referenceNumber: true,
                                        documentType: true,
                                    },
                                },
                            },
                        },
                    },
                },
            },
        })
        if (!row) throw new NotFoundException('Collection proposal not found.')
        return this.hydrateProposal(row)
    }

    async generate(dto: GenerateFicoArCollectionProposalDto, user: Actor) {
        await this.access.assertAccess(user, dto.companyId)
        const asOfDate = day(dto.asOfDate ?? new Date())
        const openItems = await this.prisma.ficoArOpenItem.findMany({
            where: {
                companyId: dto.companyId,
                ...(dto.customerId ? { customerId: dto.customerId } : {}),
                direction: 'DEBIT',
                status: { in: ['OPEN', 'PARTIALLY_CLEARED'] },
                collectionBlocked: false,
                ...(dto.openItemIds?.length
                    ? { id: { in: dto.openItemIds } }
                    : {}),
                ...(dto.dueDateFrom || dto.dueDateTo
                    ? {
                          dueDate: {
                              ...(dto.dueDateFrom
                                  ? { gte: day(dto.dueDateFrom) }
                                  : {}),
                              ...(dto.dueDateTo ? { lte: day(dto.dueDateTo) } : {}),
                          },
                      }
                    : {}),
            },
            include: {
                customer: {
                    select: {
                        id: true,
                        customerNumber: true,
                        companyName: true,
                    },
                },
                document: {
                    select: { referenceNumber: true, documentType: true },
                },
            },
            orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
        })

        const minOverdue = dto.minOverdueDays ?? 0
        const minAmount = money(dto.minOutstandingAmount ?? 0)
        const eligible = openItems.filter((item) => {
            const days = overdueDays(asOfDate, item.dueDate)
            if (days < minOverdue) return false
            if (!matchesAgingBucket(days, dto.agingBucket)) return false
            if (money(item.openAmount).lt(minAmount)) return false
            return true
        })
        if (!eligible.length) {
            throw new BadRequestException(
                'No open receivables matched the collection proposal filters.',
            )
        }

        const byCustomer = new Map<string, typeof eligible>()
        for (const item of eligible) {
            const list = byCustomer.get(item.customerId) ?? []
            list.push(item)
            byCustomer.set(item.customerId, list)
        }

        const created = []
        for (const [customerId, items] of byCustomer.entries()) {
            const blocked = await this.prisma.ficoCustomerCompanyAccount.findUnique({
                where: {
                    customerId_companyId: {
                        customerId,
                        companyId: dto.companyId,
                    },
                },
                select: { collectionBlocked: true },
            })
            if (blocked?.collectionBlocked) continue

            let totalReceivable = new Decimal(0)
            let overdueAmount = new Decimal(0)
            for (const item of items) {
                const amount = money(item.openAmount)
                totalReceivable = totalReceivable.plus(amount)
                if (overdueDays(asOfDate, item.dueDate) > 0) {
                    overdueAmount = overdueAmount.plus(amount)
                }
            }
            const proposalNumber = await this.nextProposalNumber(dto.companyId)
            const proposal = await this.prisma.ficoArCollectionProposal.create({
                data: {
                    companyId: dto.companyId,
                    customerId,
                    proposalNumber,
                    status: 'PENDING',
                    asOfDate,
                    expectedCollectionDate: dto.expectedCollectionDate
                        ? day(dto.expectedCollectionDate)
                        : null,
                    currencyCode: items[0]?.currencyCode ?? 'PHP',
                    totalReceivable,
                    overdueAmount,
                    proposedAmount: totalReceivable,
                    collectedAmount: new Decimal(0),
                    agingBucket: dto.agingBucket ?? null,
                    minOverdueDays: dto.minOverdueDays ?? null,
                    remarks: dto.remarks?.trim() || null,
                    createdBy: user?.id ?? null,
                    updatedBy: user?.id ?? null,
                    lines: {
                        create: items.map((item) => ({
                            openItemId: item.id,
                            proposedAmount: money(item.openAmount),
                            included: true,
                        })),
                    },
                },
                include: {
                    customer: {
                        select: {
                            id: true,
                            customerNumber: true,
                            companyName: true,
                            contactName: true,
                        },
                    },
                    lines: {
                        include: {
                            openItem: {
                                select: {
                                    id: true,
                                    openAmount: true,
                                    originalAmount: true,
                                    dueDate: true,
                                    status: true,
                                    document: {
                                        select: {
                                            id: true,
                                            referenceNumber: true,
                                            documentType: true,
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            })
            await this.prisma.ficoAccountingAuditLog.create({
                data: {
                    companyId: dto.companyId,
                    actorId: user?.id ?? null,
                    action: 'AR_COLLECTION_PROPOSAL_GENERATE',
                    entityType: 'FicoArCollectionProposal',
                    entityId: proposal.id,
                    newValues: {
                        proposalNumber,
                        customerId,
                        proposedAmount: totalReceivable.toString(),
                        lineCount: items.length,
                    },
                },
            })
            created.push(await this.hydrateProposal(proposal))
        }
        if (!created.length) {
            throw new BadRequestException(
                'Matched invoices belong to collection-blocked customers.',
            )
        }
        return { createdCount: created.length, proposals: created }
    }

    async update(
        id: string,
        dto: UpdateFicoArCollectionProposalDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const existing = await this.prisma.ficoArCollectionProposal.findFirst({
            where: { id, companyId: dto.companyId },
            include: { lines: true },
        })
        if (!existing) throw new NotFoundException('Collection proposal not found.')
        if (existing.status === 'CANCELLED' && dto.status !== 'CANCELLED') {
            throw new BadRequestException('Cancelled proposals cannot be reopened.')
        }
        if (dto.status === 'CANCELLED' && !dto.cancelReason?.trim()) {
            throw new BadRequestException('Cancel reason is required.')
        }
        const allowedManualStatuses = new Set([
            'PENDING',
            'FOLLOWED_UP',
            'PROMISED_PAYMENT',
            'CANCELLED',
        ])
        if (dto.status && !allowedManualStatuses.has(dto.status)) {
            if (
                dto.status !== 'PARTIALLY_COLLECTED' &&
                dto.status !== 'COLLECTED'
            ) {
                throw new BadRequestException(
                    `Unsupported collection proposal status ${dto.status}.`,
                )
            }
        }

        if (dto.lines?.length) {
            for (const line of dto.lines) {
                const hit = existing.lines.find((row) => row.openItemId === line.openItemId)
                if (!hit) {
                    throw new BadRequestException(
                        `Open item ${line.openItemId} is not on this proposal.`,
                    )
                }
                await this.prisma.ficoArCollectionProposalLine.update({
                    where: { id: hit.id },
                    data: {
                        included: line.included ?? hit.included,
                        proposedAmount:
                            line.proposedAmount !== undefined
                                ? money(line.proposedAmount)
                                : hit.proposedAmount,
                    },
                })
            }
        }

        const lines = await this.prisma.ficoArCollectionProposalLine.findMany({
            where: { proposalId: id, included: true },
        })
        const proposedAmount = lines.reduce(
            (sum, line) => sum.plus(money(line.proposedAmount)),
            new Decimal(0),
        )

        // Manual statuses must not invent journals — only operational follow-up.
        const nextStatus =
            dto.status === 'PARTIALLY_COLLECTED' || dto.status === 'COLLECTED'
                ? existing.status
                : dto.status ?? existing.status

        await this.prisma.ficoArCollectionProposal.update({
            where: { id },
            data: {
                status: nextStatus,
                followUpDate: dto.followUpDate ? day(dto.followUpDate) : existing.followUpDate,
                expectedCollectionDate: dto.expectedCollectionDate
                    ? day(dto.expectedCollectionDate)
                    : existing.expectedCollectionDate,
                promisedAmount:
                    dto.promisedAmount !== undefined
                        ? money(dto.promisedAmount)
                        : existing.promisedAmount,
                remarks:
                    dto.remarks !== undefined
                        ? dto.remarks.trim() || null
                        : existing.remarks,
                assignedUserId:
                    dto.assignedUserId !== undefined
                        ? dto.assignedUserId.trim() || null
                        : existing.assignedUserId,
                cancelReason:
                    dto.status === 'CANCELLED'
                        ? dto.cancelReason?.trim() || null
                        : existing.cancelReason,
                proposedAmount,
                updatedBy: user?.id ?? null,
            },
        })
        await this.prisma.ficoAccountingAuditLog.create({
            data: {
                companyId: dto.companyId,
                actorId: user?.id ?? null,
                action: 'AR_COLLECTION_PROPOSAL_UPDATE',
                entityType: 'FicoArCollectionProposal',
                entityId: id,
                newValues: {
                    status: nextStatus,
                    promisedAmount: dto.promisedAmount ?? null,
                    assignedUserId: dto.assignedUserId ?? null,
                },
                reason: dto.cancelReason?.trim() || dto.remarks?.trim() || null,
            },
        })
        return this.get(id, dto.companyId, user)
    }

    private async hydrateProposal(row: any) {
        const collectedAmount = await this.collectedAgainstProposal(row)
        let status = row.status as string
        if (status !== 'CANCELLED') {
            if (collectedAmount.gte(money(row.proposedAmount)) && money(row.proposedAmount).gt(0)) {
                status = 'COLLECTED'
            } else if (collectedAmount.gt(0)) {
                status = 'PARTIALLY_COLLECTED'
            }
        }
        if (status !== row.status || !money(row.collectedAmount).eq(collectedAmount)) {
            await this.prisma.ficoArCollectionProposal.update({
                where: { id: row.id },
                data: {
                    status,
                    collectedAmount,
                },
            })
        }
        return {
            ...row,
            status,
            totalReceivable: money(row.totalReceivable).toString(),
            overdueAmount: money(row.overdueAmount).toString(),
            proposedAmount: money(row.proposedAmount).toString(),
            promisedAmount: row.promisedAmount
                ? money(row.promisedAmount).toString()
                : null,
            collectedAmount: collectedAmount.toString(),
            lines: (row.lines ?? []).map((line: any) => ({
                ...line,
                proposedAmount: money(line.proposedAmount).toString(),
                openItem: line.openItem
                    ? {
                          ...line.openItem,
                          openAmount: money(line.openItem.openAmount).toString(),
                          originalAmount: money(
                              line.openItem.originalAmount,
                          ).toString(),
                      }
                    : null,
            })),
        }
    }

    private async collectedAgainstProposal(row: {
        id: string
        createdAt: Date
        lines: Array<{ openItemId: string; included: boolean }>
    }) {
        const openItemIds = row.lines
            .filter((line) => line.included)
            .map((line) => line.openItemId)
        if (!openItemIds.length) return new Decimal(0)
        const allocations = await this.prisma.ficoArPaymentAllocation.findMany({
            where: {
                openItemId: { in: openItemIds },
                status: 'CLEARED',
                createdAt: { gte: row.createdAt },
            },
            select: { amount: true },
        })
        return allocations.reduce(
            (sum, allocation) => sum.plus(money(allocation.amount)),
            new Decimal(0),
        )
    }

    private async nextProposalNumber(companyId: string) {
        const count = await this.prisma.ficoArCollectionProposal.count({
            where: { companyId },
        })
        return `ARCP-${String(count + 1).padStart(6, '0')}`
    }
}
