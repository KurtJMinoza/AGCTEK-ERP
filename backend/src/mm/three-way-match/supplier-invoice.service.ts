import {
    Injectable,
    NotFoundException,
    BadRequestException,
    ConflictException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { Decimal } from '@prisma/client/runtime/library'
import {
    CreateSupplierInvoiceDto,
    UpdateSupplierInvoiceDto,
    SupplierInvoiceQueryDto,
} from './dto/three-way-match.dto'

const INVOICE_INCLUDES = {
    company: {
        select: {
            id: true,
            code: true,
            name: true,
            logoUrl: true,
            address: true,
            tin: true,
        },
    },
    supplier: true,
    purchaseOrder: { include: { currency: true, supplier: true } },
    currency: true,
    taxCode: true,
    withholdingTaxCode: true,
    lines: {
        include: {
            material: true,
            uom: { select: { id: true, code: true, name: true } },
            purchaseOrderLine: true,
            receipts: {
                include: {
                    goodsReceiptLine: {
                        include: { receipt: true },
                    },
                },
            },
        },
        orderBy: { lineNumber: 'asc' as const },
    },
    exceptions: true,
    attachments: {
        where: { deletedAt: null },
        orderBy: { uploadedAt: 'desc' as const },
    },
    ficoApDocuments: {
        select: {
            id: true,
            documentType: true,
            status: true,
            journalEntryId: true,
            reconciliationAccountCode: true,
            postingDate: true,
            dueDate: true,
            liabilityAmount: true,
            paymentBlocked: true,
            openItem: {
                select: { id: true, status: true, openAmount: true, originalAmount: true },
            },
            journalEntry: {
                select: { id: true, documentNumber: true, status: true },
            },
        },
    },
}

function normalizeSupplierReference(value: string) {
    return value.trim().replace(/\s+/g, ' ').toUpperCase()
}

@Injectable()
export class SupplierInvoiceService {
    constructor(private prisma: PrismaService) {}

    async findAll(query: SupplierInvoiceQueryDto) {
        const page = query.page ?? 1
        const limit = query.limit ?? 20
        const where: Prisma.MmSupplierInvoiceWhereInput = {}
        if (query.companyId) where.companyId = query.companyId
        if (query.supplierId) where.supplierId = query.supplierId
        if (query.purchaseOrderId) where.purchaseOrderId = query.purchaseOrderId
        if (query.status) where.status = query.status
        if (query.lifecycleStatus) where.lifecycleStatus = query.lifecycleStatus
        if (query.matchingStatus) where.matchingStatus = query.matchingStatus
        if (query.search) {
            where.OR = [
                { invoiceNumber: { contains: query.search, mode: 'insensitive' } },
                {
                    supplierInvoiceReference: {
                        contains: query.search,
                        mode: 'insensitive',
                    },
                },
            ]
        }

        const [data, total] = await Promise.all([
            this.prisma.mmSupplierInvoice.findMany({
                where,
                include: {
                    supplier: true,
                    purchaseOrder: true,
                    currency: true,
                    ficoApDocuments: {
                        select: {
                            id: true,
                            documentType: true,
                            status: true,
                            journalEntryId: true,
                            dueDate: true,
                            liabilityAmount: true,
                            paymentBlocked: true,
                            journalEntry: {
                                select: { id: true, documentNumber: true, status: true },
                            },
                        },
                    },
                    _count: { select: { lines: true, exceptions: true, attachments: true } },
                },
                orderBy: { createdAt: 'desc' },
                skip: (page - 1) * limit,
                take: limit,
            }),
            this.prisma.mmSupplierInvoice.count({ where }),
        ])

        return {
            data: data.map((row) => this.withDerivedFields(row)),
            meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
        }
    }

    async findOne(id: string) {
        const inv = await this.prisma.mmSupplierInvoice.findUnique({
            where: { id },
            include: INVOICE_INCLUDES,
        })
        if (!inv) throw new NotFoundException('Supplier invoice not found')
        return this.withDerivedFields(inv)
    }

    async create(dto: CreateSupplierInvoiceDto) {
        if (!dto.lines?.length) {
            throw new BadRequestException('At least one invoice line is required')
        }

        const po = await this.prisma.mmPurchaseOrder.findUnique({
            where: { id: dto.purchaseOrderId },
            include: { lines: true },
        })
        if (!po) throw new BadRequestException('Purchase order not found')
        if (po.companyId !== dto.companyId) {
            throw new BadRequestException('PO company mismatch')
        }
        if (po.supplierId && po.supplierId !== dto.supplierId) {
            throw new BadRequestException(
                'Invoice supplier must match purchase order supplier',
            )
        }

        await this.assertSupplierActive(dto.supplierId, dto.companyId)
        const matchingMode = dto.matchingMode ?? 'THREE_WAY'
        await this.validateLines(dto.lines, po, matchingMode)

        const reference = dto.supplierInvoiceReference.trim()
        const normalized = normalizeSupplierReference(reference)
        const duplicateMeta = await this.resolveDuplicateSequence({
            companyId: dto.companyId,
            supplierId: dto.supplierId,
            normalized,
            allowDuplicate: dto.allowDuplicateReference === true,
            reason: dto.duplicateOverrideReason,
            actorId: dto.createdBy,
        })

        const invoiceNumber = await this.generateInvoiceNumber()
        const discountAmount = new Decimal(dto.discountAmount ?? 0)
        let subtotalAmount = new Decimal(0)
        let taxAmount = new Decimal(dto.taxAmount ?? 0)

        const lineCreates = dto.lines.map((l, idx) => {
            const qty = new Decimal(l.invoicedQuantity)
            const price = new Decimal(l.unitPrice)
            const lineDiscount = new Decimal(l.discountAmount ?? 0)
            const tax = new Decimal(l.taxAmount ?? 0)
            const netAmount = qty.mul(price).minus(lineDiscount)
            const grossAmount = netAmount.plus(tax)
            subtotalAmount = subtotalAmount.plus(netAmount)
            if (dto.taxAmount === undefined) taxAmount = taxAmount.plus(tax)

            return {
                lineNumber: idx + 1,
                materialId: l.materialId,
                purchaseOrderLineId: l.purchaseOrderLineId,
                uomId: l.uomId,
                description: l.description ?? null,
                invoicedQuantity: qty,
                unitPrice: price,
                discountAmount: lineDiscount,
                netAmount,
                taxCodeId: l.taxCodeId ?? null,
                taxAmount: tax,
                grossAmount,
                lineTotal: grossAmount,
                expenseClassification: l.expenseClassification ?? null,
                costCenterCode: l.costCenterCode ?? null,
                profitCenterCode: l.profitCenterCode ?? null,
                projectCode: l.projectCode ?? null,
                remarks: l.remarks ?? null,
                receipts: {
                    create: (l.receipts ?? []).map((r) => ({
                        goodsReceiptLineId: r.goodsReceiptLineId,
                        allocatedQuantity: new Decimal(r.allocatedQuantity),
                    })),
                },
            }
        })

        const taxableAmount = Decimal.max(subtotalAmount.minus(discountAmount), 0)
        const totalAmount = taxableAmount.plus(taxAmount)
        const paymentBlocked = dto.paymentBlocked ?? false

        try {
            const created = await this.prisma.mmSupplierInvoice.create({
                data: {
                    invoiceNumber,
                    supplierInvoiceReference: reference,
                    supplierInvoiceReferenceNormalized: normalized,
                    companyId: dto.companyId,
                    branchId: dto.branchId ?? null,
                    supplierId: dto.supplierId,
                    purchaseOrderId: dto.purchaseOrderId,
                    invoiceType: dto.invoiceType ?? 'PO_BASED',
                    matchingMode,
                    currencyId: dto.currencyId ?? po.currencyId ?? null,
                    exchangeRate:
                        dto.exchangeRate != null ? new Decimal(dto.exchangeRate) : null,
                    invoiceDate: new Date(dto.invoiceDate),
                    documentDate: new Date(dto.documentDate ?? dto.invoiceDate),
                    postingDate: dto.postingDate ? new Date(dto.postingDate) : null,
                    baselineDate: dto.baselineDate ? new Date(dto.baselineDate) : null,
                    dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
                    paymentTermsId: dto.paymentTermsId ?? null,
                    taxCodeId: dto.taxCodeId ?? null,
                    withholdingTaxCodeId: dto.withholdingTaxCodeId ?? null,
                    subtotalAmount,
                    discountAmount,
                    taxableAmount,
                    taxAmount,
                    totalAmount,
                    description: dto.description ?? null,
                    externalReference: dto.externalReference ?? null,
                    status: 'DRAFT',
                    lifecycleStatus: 'DRAFT',
                    matchingStatus: matchingMode === 'TWO_WAY' ? 'PENDING' : 'PENDING',
                    postingStatus: 'NOT_POSTED',
                    settlementStatus: 'NOT_APPLICABLE',
                    paymentControlStatus: paymentBlocked ? 'PAYMENT_BLOCKED' : 'UNBLOCKED',
                    paymentBlocked,
                    duplicateSequence: duplicateMeta.sequence,
                    duplicateOverrideReason: duplicateMeta.reason,
                    duplicateOverrideBy: duplicateMeta.by,
                    duplicateOverrideAt: duplicateMeta.at,
                    createdBy: dto.createdBy ?? null,
                    remarks: dto.remarks ?? null,
                    lines: { create: lineCreates },
                },
                include: INVOICE_INCLUDES,
            })

            if (duplicateMeta.sequence > 0) {
                await this.prisma.ficoAccountingAuditLog.create({
                    data: {
                        companyId: dto.companyId,
                        actorId: dto.createdBy ?? null,
                        action: 'SUPPLIER_INVOICE_DUPLICATE_OVERRIDE',
                        entityType: 'MmSupplierInvoice',
                        entityId: created.id,
                        reason: duplicateMeta.reason,
                        newValues: {
                            supplierInvoiceReference: reference,
                            duplicateSequence: duplicateMeta.sequence,
                        },
                    },
                })
            }

            return this.withDerivedFields(created)
        } catch (error) {
            if (
                error instanceof Prisma.PrismaClientKnownRequestError &&
                error.code === 'P2002'
            ) {
                throw new ConflictException(
                    `Duplicate supplier invoice reference "${reference}" already exists for this supplier and company.`,
                )
            }
            throw error
        }
    }

    async update(id: string, dto: UpdateSupplierInvoiceDto) {
        const inv = await this.findOne(id)
        if (inv.lifecycleStatus !== 'DRAFT' && inv.status !== 'DRAFT') {
            throw new BadRequestException('Only DRAFT invoices can be updated')
        }

        const matchingMode = dto.matchingMode ?? inv.matchingMode ?? 'THREE_WAY'
        let duplicatePatch: Record<string, unknown> = {}
        if (dto.supplierInvoiceReference !== undefined) {
            const reference = dto.supplierInvoiceReference.trim()
            const normalized = normalizeSupplierReference(reference)
            const duplicateMeta = await this.resolveDuplicateSequence({
                companyId: inv.companyId,
                supplierId: inv.supplierId,
                normalized,
                allowDuplicate: dto.allowDuplicateReference === true,
                reason: dto.duplicateOverrideReason,
                actorId: inv.createdBy,
                excludeInvoiceId: id,
            })
            duplicatePatch = {
                supplierInvoiceReference: reference,
                supplierInvoiceReferenceNormalized: normalized,
                duplicateSequence: duplicateMeta.sequence,
                duplicateOverrideReason: duplicateMeta.reason,
                duplicateOverrideBy: duplicateMeta.by,
                duplicateOverrideAt: duplicateMeta.at,
            }
        }

        if (dto.lines) {
            const po = await this.prisma.mmPurchaseOrder.findUnique({
                where: { id: inv.purchaseOrderId },
                include: { lines: true },
            })
            if (!po) throw new BadRequestException('Purchase order not found')
            await this.validateLines(dto.lines, po, matchingMode)

            await this.prisma.mmSupplierInvoiceLineReceipt.deleteMany({
                where: { invoiceLine: { invoiceId: id } },
            })
            await this.prisma.mmSupplierInvoiceLine.deleteMany({
                where: { invoiceId: id },
            })

            const discountAmount = new Decimal(
                dto.discountAmount ?? inv.discountAmount ?? 0,
            )
            let subtotalAmount = new Decimal(0)
            let taxAmount = new Decimal(dto.taxAmount ?? 0)
            for (let i = 0; i < dto.lines.length; i++) {
                const l = dto.lines[i]
                const qty = new Decimal(l.invoicedQuantity)
                const price = new Decimal(l.unitPrice)
                const lineDiscount = new Decimal(l.discountAmount ?? 0)
                const tax = new Decimal(l.taxAmount ?? 0)
                const netAmount = qty.mul(price).minus(lineDiscount)
                const grossAmount = netAmount.plus(tax)
                subtotalAmount = subtotalAmount.plus(netAmount)
                if (dto.taxAmount === undefined) taxAmount = taxAmount.plus(tax)

                await this.prisma.mmSupplierInvoiceLine.create({
                    data: {
                        invoiceId: id,
                        lineNumber: i + 1,
                        materialId: l.materialId,
                        purchaseOrderLineId: l.purchaseOrderLineId,
                        uomId: l.uomId,
                        description: l.description ?? null,
                        invoicedQuantity: qty,
                        unitPrice: price,
                        discountAmount: lineDiscount,
                        netAmount,
                        taxCodeId: l.taxCodeId ?? null,
                        taxAmount: tax,
                        grossAmount,
                        lineTotal: grossAmount,
                        expenseClassification: l.expenseClassification ?? null,
                        costCenterCode: l.costCenterCode ?? null,
                        profitCenterCode: l.profitCenterCode ?? null,
                        projectCode: l.projectCode ?? null,
                        remarks: l.remarks ?? null,
                        receipts: {
                            create: (l.receipts ?? []).map((r) => ({
                                goodsReceiptLineId: r.goodsReceiptLineId,
                                allocatedQuantity: new Decimal(r.allocatedQuantity),
                            })),
                        },
                    },
                })
            }

            const taxableAmount = Decimal.max(subtotalAmount.minus(discountAmount), 0)
            const totalAmount = taxableAmount.plus(taxAmount)
            const paymentBlocked =
                dto.paymentBlocked !== undefined ? dto.paymentBlocked : inv.paymentBlocked

            return this.prisma.mmSupplierInvoice
                .update({
                    where: { id },
                    data: {
                        ...duplicatePatch,
                        invoiceType: dto.invoiceType ?? undefined,
                        matchingMode,
                        invoiceDate: dto.invoiceDate
                            ? new Date(dto.invoiceDate)
                            : undefined,
                        documentDate:
                            dto.documentDate !== undefined
                                ? dto.documentDate
                                    ? new Date(dto.documentDate)
                                    : null
                                : undefined,
                        postingDate:
                            dto.postingDate !== undefined
                                ? dto.postingDate
                                    ? new Date(dto.postingDate)
                                    : null
                                : undefined,
                        baselineDate:
                            dto.baselineDate !== undefined
                                ? dto.baselineDate
                                    ? new Date(dto.baselineDate)
                                    : null
                                : undefined,
                        dueDate:
                            dto.dueDate !== undefined
                                ? dto.dueDate
                                    ? new Date(dto.dueDate)
                                    : null
                                : undefined,
                        taxCodeId:
                            dto.taxCodeId !== undefined ? dto.taxCodeId || null : undefined,
                        withholdingTaxCodeId:
                            dto.withholdingTaxCodeId !== undefined
                                ? dto.withholdingTaxCodeId || null
                                : undefined,
                        paymentBlocked,
                        paymentControlStatus: paymentBlocked
                            ? 'PAYMENT_BLOCKED'
                            : 'UNBLOCKED',
                        subtotalAmount,
                        discountAmount,
                        taxableAmount,
                        taxAmount,
                        totalAmount,
                        description: dto.description ?? undefined,
                        externalReference: dto.externalReference ?? undefined,
                        currencyId: dto.currencyId ?? undefined,
                        remarks: dto.remarks ?? undefined,
                    },
                    include: INVOICE_INCLUDES,
                })
                .then((row) => this.withDerivedFields(row))
        }

        const paymentBlocked =
            dto.paymentBlocked !== undefined ? dto.paymentBlocked : undefined
        return this.prisma.mmSupplierInvoice
            .update({
                where: { id },
                data: {
                    ...duplicatePatch,
                    invoiceType: dto.invoiceType ?? undefined,
                    matchingMode: dto.matchingMode ?? undefined,
                    invoiceDate: dto.invoiceDate ? new Date(dto.invoiceDate) : undefined,
                    documentDate:
                        dto.documentDate !== undefined
                            ? dto.documentDate
                                ? new Date(dto.documentDate)
                                : null
                            : undefined,
                    postingDate:
                        dto.postingDate !== undefined
                            ? dto.postingDate
                                ? new Date(dto.postingDate)
                                : null
                            : undefined,
                    baselineDate:
                        dto.baselineDate !== undefined
                            ? dto.baselineDate
                                ? new Date(dto.baselineDate)
                                : null
                            : undefined,
                    dueDate:
                        dto.dueDate !== undefined
                            ? dto.dueDate
                                ? new Date(dto.dueDate)
                                : null
                            : undefined,
                    taxCodeId:
                        dto.taxCodeId !== undefined ? dto.taxCodeId || null : undefined,
                    withholdingTaxCodeId:
                        dto.withholdingTaxCodeId !== undefined
                            ? dto.withholdingTaxCodeId || null
                            : undefined,
                    paymentBlocked,
                    paymentControlStatus:
                        paymentBlocked === undefined
                            ? undefined
                            : paymentBlocked
                              ? 'PAYMENT_BLOCKED'
                              : 'UNBLOCKED',
                    taxAmount:
                        dto.taxAmount !== undefined
                            ? new Decimal(dto.taxAmount)
                            : undefined,
                    discountAmount:
                        dto.discountAmount !== undefined
                            ? new Decimal(dto.discountAmount)
                            : undefined,
                    description: dto.description ?? undefined,
                    externalReference: dto.externalReference ?? undefined,
                    currencyId: dto.currencyId ?? undefined,
                    remarks: dto.remarks ?? undefined,
                },
                include: INVOICE_INCLUDES,
            })
            .then((row) => this.withDerivedFields(row))
    }

    async submit(id: string) {
        const inv = await this.findOne(id)
        if (inv.lifecycleStatus !== 'DRAFT' && inv.status !== 'DRAFT') {
            throw new BadRequestException('Only DRAFT invoices can be submitted')
        }
        if (!inv.lines.length) {
            throw new BadRequestException('Invoice has no lines')
        }
        if (!inv.supplierInvoiceReference) {
            throw new BadRequestException(
                'Supplier invoice reference is required before submit.',
            )
        }
        await this.assertSupplierActive(inv.supplierId, inv.companyId)

        const warnings = await this.findSuspiciousDuplicates(inv)
        const updated = await this.prisma.mmSupplierInvoice.update({
            where: { id },
            data: {
                status: 'SUBMITTED',
                lifecycleStatus: 'SUBMITTED',
                matchingStatus: 'PENDING',
                submittedAt: new Date(),
            },
            include: INVOICE_INCLUDES,
        })
        return {
            ...this.withDerivedFields(updated),
            duplicateWarnings: warnings,
        }
    }

    async markPosted(id: string, actorId?: string | null) {
        return this.prisma.mmSupplierInvoice.update({
            where: { id },
            data: {
                status: 'POSTED',
                lifecycleStatus: 'POSTED',
                postingStatus: 'POSTED',
                settlementStatus: 'OPEN',
                postedBy: actorId ?? null,
                postedAt: new Date(),
            },
            include: INVOICE_INCLUDES,
        })
    }

    private withDerivedFields<T extends Record<string, any>>(inv: T) {
        const dueDate = inv.dueDate ? new Date(inv.dueDate) : null
        const openItem = inv.ficoApDocuments?.[0]?.openItem
        const openAmount = openItem ? Number(openItem.openAmount ?? 0) : null
        const overdue =
            Boolean(dueDate) &&
            dueDate!.getTime() < Date.now() &&
            (openAmount == null || openAmount > 0) &&
            inv.postingStatus === 'POSTED' &&
            inv.settlementStatus !== 'CLEARED'
        return {
            ...inv,
            overdue,
            openAmount,
        }
    }

    private async assertSupplierActive(supplierId: string, companyId: string) {
        const supplier = await this.prisma.mmSupplier.findFirst({
            where: { id: supplierId, deletedAt: null },
            select: { id: true, status: true },
        })
        if (!supplier) throw new BadRequestException('Supplier not found.')
        if (!['ACTIVE', 'APPROVED'].includes(String(supplier.status))) {
            throw new BadRequestException('Supplier is not active for invoicing.')
        }
        const account = await this.prisma.ficoSupplierCompanyAccount.findUnique({
            where: {
                supplierId_companyId: { supplierId, companyId },
            },
            select: { status: true, postingBlocked: true },
        })
        if (account?.status && account.status !== 'ACTIVE') {
            throw new BadRequestException(
                'Supplier financial profile is inactive for this company.',
            )
        }
        if (account?.postingBlocked) {
            throw new BadRequestException(
                'Supplier posting is blocked for this company.',
            )
        }
    }

    private async resolveDuplicateSequence(input: {
        companyId: string
        supplierId: string
        normalized: string
        allowDuplicate: boolean
        reason?: string | null
        actorId?: string | null
        excludeInvoiceId?: string
    }) {
        const existing = await this.prisma.mmSupplierInvoice.findFirst({
            where: {
                companyId: input.companyId,
                supplierId: input.supplierId,
                supplierInvoiceReferenceNormalized: input.normalized,
                duplicateSequence: 0,
                lifecycleStatus: { notIn: ['CANCELLED', 'REVERSED'] },
                ...(input.excludeInvoiceId
                    ? { id: { not: input.excludeInvoiceId } }
                    : {}),
            },
            select: { id: true, invoiceNumber: true },
        })
        if (!existing) {
            return { sequence: 0, reason: null, by: null, at: null }
        }
        if (!input.allowDuplicate) {
            throw new ConflictException(
                `Duplicate supplier invoice reference already used on ${existing.invoiceNumber}. Provide allowDuplicateReference and duplicateOverrideReason for an authorized exception.`,
            )
        }
        if (!input.reason?.trim()) {
            throw new BadRequestException(
                'A justification reason is required to override a duplicate supplier invoice reference.',
            )
        }
        const maxSeq = await this.prisma.mmSupplierInvoice.aggregate({
            where: {
                companyId: input.companyId,
                supplierId: input.supplierId,
                supplierInvoiceReferenceNormalized: input.normalized,
            },
            _max: { duplicateSequence: true },
        })
        return {
            sequence: (maxSeq._max.duplicateSequence ?? 0) + 1,
            reason: input.reason.trim(),
            by: input.actorId ?? null,
            at: new Date(),
        }
    }

    private async findSuspiciousDuplicates(inv: {
        id: string
        companyId: string
        supplierId: string
        invoiceDate: Date
        currencyId: string | null
        totalAmount: Decimal | number | string
        invoiceType: string
    }) {
        const amount = new Decimal(inv.totalAmount)
        const dayStart = new Date(inv.invoiceDate)
        dayStart.setUTCHours(0, 0, 0, 0)
        const dayEnd = new Date(dayStart)
        dayEnd.setUTCDate(dayEnd.getUTCDate() + 1)
        const suspects = await this.prisma.mmSupplierInvoice.findMany({
            where: {
                id: { not: inv.id },
                companyId: inv.companyId,
                supplierId: inv.supplierId,
                invoiceType: inv.invoiceType,
                lifecycleStatus: { notIn: ['CANCELLED', 'REVERSED'] },
                invoiceDate: { gte: dayStart, lt: dayEnd },
                ...(inv.currencyId ? { currencyId: inv.currencyId } : {}),
            },
            select: {
                id: true,
                invoiceNumber: true,
                supplierInvoiceReference: true,
                totalAmount: true,
            },
            take: 20,
        })
        return suspects
            .filter((row) => amount.minus(row.totalAmount).abs().lte(0.01))
            .map((row) => ({
                invoiceId: row.id,
                invoiceNumber: row.invoiceNumber,
                supplierInvoiceReference: row.supplierInvoiceReference,
                reason: 'Same supplier, date, currency, amount and document type',
            }))
    }

    private async validateLines(
        lines: CreateSupplierInvoiceDto['lines'],
        po: any,
        matchingMode: string,
    ) {
        const poLineMap = new Map(po.lines.map((l: any) => [l.id, l]))

        for (const line of lines) {
            const poLine: any = poLineMap.get(line.purchaseOrderLineId)
            if (!poLine) {
                throw new BadRequestException(
                    `PO line ${line.purchaseOrderLineId} not on purchase order`,
                )
            }
            if (poLine.materialId !== line.materialId) {
                throw new BadRequestException(
                    'Invoice line material must match PO line material',
                )
            }

            if (matchingMode === 'THREE_WAY') {
                if (!line.receipts?.length) {
                    throw new BadRequestException(
                        'Each three-way invoice line requires at least one GR allocation',
                    )
                }
            }

            for (const r of line.receipts ?? []) {
                const grLine = await this.prisma.mmGoodsReceiptLine.findUnique({
                    where: { id: r.goodsReceiptLineId },
                    include: { receipt: true },
                })
                if (!grLine) {
                    throw new BadRequestException(
                        `Goods receipt line ${r.goodsReceiptLineId} not found`,
                    )
                }
                if (grLine.receipt.status !== 'POSTED') {
                    throw new BadRequestException(
                        'Only POSTED goods receipt lines can be allocated',
                    )
                }
                if (
                    grLine.receipt.purchaseOrderId &&
                    grLine.receipt.purchaseOrderId !== po.id
                ) {
                    throw new BadRequestException(
                        'GR does not belong to the invoice purchase order',
                    )
                }
                if (
                    grLine.purchaseOrderLineId &&
                    grLine.purchaseOrderLineId !== line.purchaseOrderLineId
                ) {
                    throw new BadRequestException(
                        'GR line is not linked to the invoice PO line',
                    )
                }

                const used = await this.prisma.mmSupplierInvoiceLineReceipt.aggregate({
                    where: {
                        goodsReceiptLineId: r.goodsReceiptLineId,
                        invoiceLine: {
                            invoice: {
                                lifecycleStatus: { notIn: ['CANCELLED', 'REVERSED'] },
                            },
                        },
                    },
                    _sum: { allocatedQuantity: true },
                })
                const alreadyUsed = new Decimal(used._sum.allocatedQuantity ?? 0)
                const remaining = new Decimal(grLine.quantity).minus(alreadyUsed)
                if (new Decimal(r.allocatedQuantity).gt(remaining)) {
                    throw new BadRequestException(
                        `Allocated quantity ${r.allocatedQuantity} exceeds remaining receivable ${remaining} on goods receipt line ${r.goodsReceiptLineId}`,
                    )
                }
            }
        }
    }

    private async generateInvoiceNumber(): Promise<string> {
        const today = new Date()
        const dateStr = today.toISOString().slice(0, 10).replace(/-/g, '')
        const prefix = `SINV-${dateStr}-`
        const last = await this.prisma.mmSupplierInvoice.findFirst({
            where: { invoiceNumber: { startsWith: prefix } },
            orderBy: { invoiceNumber: 'desc' },
        })
        let seq = 1
        if (last) {
            const n = parseInt(last.invoiceNumber.replace(prefix, ''), 10)
            if (!isNaN(n)) seq = n + 1
        }
        return `${prefix}${String(seq).padStart(5, '0')}`
    }
}
