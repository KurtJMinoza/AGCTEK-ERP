import { Decimal } from '@prisma/client/runtime/library'
import { FicoAccountsPayableService } from './fico-accounts-payable.service'

describe('FicoAccountsPayableService', () => {
    const invoice = {
        id: 'invoice-1',
        invoiceNumber: 'SINV-0001',
        companyId: 'company-1',
        supplierId: 'supplier-1',
        purchaseOrderId: 'po-1',
        invoiceDate: new Date('2026-11-25T00:00:00.000Z'),
        postingDate: null,
        baselineDate: null,
        dueDate: null,
        approvedAt: new Date('2026-11-25T00:00:00.000Z'),
        approvedBy: 'approver-1',
        paymentEligible: true,
        status: 'MATCHED',
        lifecycleStatus: 'APPROVED',
        matchingStatus: 'MATCHED',
        matchingMode: 'THREE_WAY',
        invoiceType: 'PO_BASED',
        postingStatus: 'PENDING',
        paymentBlocked: false,
        totalAmount: new Decimal(100),
        taxAmount: new Decimal(0),
        taxCodeId: null,
        withholdingTaxCodeId: null,
        supplier: {
            paymentTerms: { dueDays: 30 },
        },
        currency: { code: 'PHP' },
        taxCode: null,
        withholdingTaxCode: null,
        exceptions: [],
        lines: [
            {
                id: 'invoice-line-1',
                invoicedQuantity: new Decimal(10),
                lineTotal: new Decimal(100),
                taxAmount: new Decimal(0),
                receipts: [
                    {
                        goodsReceiptLineId: 'gr-line-1',
                        allocatedQuantity: new Decimal(10),
                    },
                ],
            },
        ],
    }

    it('posts an approved matched MM invoice through the centralized journal and creates AP open-item state atomically', async () => {
        const tx = {
            ficoApDocument: {
                create: jest.fn().mockResolvedValue({ id: 'ap-document-1' }),
            },
            ficoApOpenItem: { create: jest.fn().mockResolvedValue({ id: 'item-1' }) },
            ficoApGrIrAllocation: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
            ficoAccountingAuditLog: { create: jest.fn() },
            mmSupplierInvoice: { update: jest.fn() },
        }
        const prisma: any = {
            mmSupplierInvoice: {
                findUnique: jest.fn().mockResolvedValue(invoice),
                findFirst: jest.fn().mockResolvedValue(null),
            },
            ficoApDocument: {
                findUnique: jest.fn().mockResolvedValue(null),
                findFirst: jest.fn().mockResolvedValue(null),
            },
            ficoSupplierCompanyAccount: { findUnique: jest.fn().mockResolvedValue(null) },
            ficoGlAccount: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 'ap-recon',
                    accountCode: '210000',
                    accountName: 'Trade payables',
                    accountType: 'LIABILITY',
                    isReconciliationAccount: true,
                    reconciliationType: 'AP',
                }),
            },
        }
        const resolution = {
            resolve: jest
                .fn()
                .mockResolvedValueOnce({
                    debitLines: [],
                    creditLines: [
                        {
                            glAccountId: 'ap-recon',
                            accountCode: '210000',
                        },
                    ],
                })
                .mockResolvedValueOnce({
                    debitLines: [
                        {
                            glAccountId: 'grir',
                            accountCode: '220000',
                        },
                    ],
                    creditLines: [],
                }),
        }
        const journal = {
            postAutomaticJournal: jest.fn(async (request: any) => {
                await request.afterPersist(tx, {
                    id: 'journal-1',
                    documentNumber: 'SI-000001',
                    postedAt: new Date('2026-11-25T00:00:00.000Z'),
                })
                return {
                    journalEntryId: 'journal-1',
                    documentNumber: 'SI-000001',
                    postedAt: new Date('2026-11-25T00:00:00.000Z'),
                    created: true,
                    duplicate: false,
                }
            }),
        }
        const grirOpenItems = {
            applyInvoiceAllocations: jest.fn().mockResolvedValue([]),
        }
        const service = new FicoAccountsPayableService(
            prisma,
            { assertAccess: jest.fn() } as any,
            resolution as any,
            { assertAccountPostable: jest.fn().mockResolvedValue({}) } as any,
            journal as any,
            { calculate: jest.fn() } as any,
            grirOpenItems as any,
        )

        await expect(
            service.postMatchedSupplierInvoice({
                schemaVersion: 'v2',
                eventType: 'SupplierInvoiceMatched',
                companyId: 'company-1',
                postingDate: '2026-11-25T00:00:00.000Z',
                transactionDate: '2026-11-25T00:00:00.000Z',
                currencyCode: 'PHP',
                documentType: 'SUPPLIER_INVOICE',
                documentId: 'invoice-1',
                sourceModule: 'THREE_WAY_MATCH',
                accountingEffects: ['GRIR_ACCRUAL'],
                lines: [],
                financiallyRelevant: true,
                mmAccountingEventId: 'event-1',
            }),
        ).resolves.toEqual({
            created: true,
            duplicate: false,
            journalEntryId: 'journal-1',
        })

        const request = journal.postAutomaticJournal.mock.calls[0][0]
        expect(request.subledgerPosting).toBe('AP')
        expect(request.lines).toEqual([
            expect.objectContaining({
                glAccountId: 'grir',
                debit: new Decimal(100),
                credit: new Decimal(0),
            }),
            expect.objectContaining({
                glAccountId: 'ap-recon',
                debit: new Decimal(0),
                credit: new Decimal(100),
            }),
        ])
        expect(tx.ficoApDocument.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    sourceSupplierInvoiceId: 'invoice-1',
                    journalEntryId: 'journal-1',
                    liabilityAmount: new Decimal(100),
                }),
            }),
        )
        expect(tx.ficoApOpenItem.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    status: 'OPEN',
                    dueDate: new Date('2026-12-25T00:00:00.000Z'),
                }),
            }),
        )
        expect(tx.ficoApGrIrAllocation.createMany).toHaveBeenCalled()
    })

    it('rejects duplicate supplier invoice numbers before AP posting', async () => {
        const prisma: any = {
            mmSupplierInvoice: {
                findUnique: jest.fn().mockResolvedValue(invoice),
                findFirst: jest.fn().mockResolvedValue(null),
            },
            ficoApDocument: {
                findUnique: jest.fn().mockResolvedValue(null),
                findFirst: jest.fn().mockResolvedValue({ id: 'dup-ap' }),
            },
        }
        const service = new FicoAccountsPayableService(
            prisma,
            { assertAccess: jest.fn() } as any,
            { resolve: jest.fn() } as any,
            {} as any,
            { postAutomaticJournal: jest.fn() } as any,
            {} as any,
            { applyInvoiceAllocations: jest.fn() } as any,
        )
        await expect(
            service.postMatchedSupplierInvoice({
                eventType: 'SupplierInvoiceMatched',
                companyId: 'company-1',
                documentId: 'invoice-1',
            } as any),
        ).rejects.toThrow('already exists')
    })

    it('posts TWO_WAY / service invoices to PURCHASE_EXPENSE without GR/IR clearing', async () => {
        const tx = {
            ficoApDocument: {
                create: jest.fn().mockResolvedValue({ id: 'ap-document-2' }),
            },
            ficoApOpenItem: { create: jest.fn().mockResolvedValue({ id: 'item-2' }) },
            ficoApGrIrAllocation: { createMany: jest.fn() },
            ficoAccountingAuditLog: { create: jest.fn() },
            mmSupplierInvoice: { update: jest.fn() },
        }
        const serviceInvoice = {
            ...invoice,
            matchingMode: 'TWO_WAY',
            invoiceType: 'SERVICE',
            lines: [
                {
                    id: 'invoice-line-2',
                    invoicedQuantity: new Decimal(1),
                    lineTotal: new Decimal(100),
                    taxAmount: new Decimal(0),
                    receipts: [],
                },
            ],
        }
        const prisma: any = {
            mmSupplierInvoice: {
                findUnique: jest.fn().mockResolvedValue(serviceInvoice),
                findFirst: jest.fn().mockResolvedValue(null),
            },
            ficoApDocument: {
                findUnique: jest.fn().mockResolvedValue(null),
                findFirst: jest.fn().mockResolvedValue(null),
            },
            ficoSupplierCompanyAccount: { findUnique: jest.fn().mockResolvedValue(null) },
            ficoGlAccount: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 'ap-recon',
                    accountCode: '210000',
                    accountName: 'Trade payables',
                    accountType: 'LIABILITY',
                    isReconciliationAccount: true,
                    reconciliationType: 'AP',
                }),
            },
            $queryRawUnsafe: jest.fn().mockResolvedValue([{ ok: false }]),
        }
        const resolution = {
            resolve: jest
                .fn()
                .mockResolvedValueOnce({
                    debitLines: [],
                    creditLines: [
                        {
                            glAccountId: 'ap-recon',
                            accountCode: '210000',
                        },
                    ],
                })
                .mockResolvedValueOnce({
                    debitLines: [
                        {
                            glAccountId: 'expense',
                            accountCode: '610000',
                        },
                    ],
                    creditLines: [],
                }),
        }
        const journal = {
            postAutomaticJournal: jest.fn(async (request: any) => {
                await request.afterPersist(tx, {
                    id: 'journal-2',
                    documentNumber: 'SI-000002',
                    postedAt: new Date('2026-11-25T00:00:00.000Z'),
                })
                return {
                    journalEntryId: 'journal-2',
                    documentNumber: 'SI-000002',
                    postedAt: new Date('2026-11-25T00:00:00.000Z'),
                    created: true,
                    duplicate: false,
                }
            }),
        }
        const grirOpenItems = {
            applyInvoiceAllocations: jest.fn().mockResolvedValue([]),
        }
        const service = new FicoAccountsPayableService(
            prisma,
            { assertAccess: jest.fn() } as any,
            resolution as any,
            { assertAccountPostable: jest.fn().mockResolvedValue({}) } as any,
            journal as any,
            { calculate: jest.fn() } as any,
            grirOpenItems as any,
        )

        await service.postMatchedSupplierInvoice({
            schemaVersion: 'v2',
            eventType: 'SupplierInvoiceMatched',
            companyId: 'company-1',
            postingDate: '2026-11-25T00:00:00.000Z',
            transactionDate: '2026-11-25T00:00:00.000Z',
            currencyCode: 'PHP',
            documentType: 'SUPPLIER_INVOICE',
            documentId: 'invoice-1',
            sourceModule: 'THREE_WAY_MATCH',
            accountingEffects: [],
            lines: [],
            financiallyRelevant: true,
            mmAccountingEventId: 'event-2',
        })

        const request = journal.postAutomaticJournal.mock.calls[0][0]
        expect(request.metadata.accountingRoute).toBe('PURCHASE_EXPENSE')
        expect(request.lines).toEqual([
            expect.objectContaining({
                glAccountId: 'expense',
                debit: new Decimal(100),
                credit: new Decimal(0),
            }),
            expect.objectContaining({
                glAccountId: 'ap-recon',
                debit: new Decimal(0),
                credit: new Decimal(100),
            }),
        ])
        expect(tx.ficoApGrIrAllocation.createMany).not.toHaveBeenCalled()
        expect(grirOpenItems.applyInvoiceAllocations).not.toHaveBeenCalled()
    })

    it('posts GR-based invoice with recoverable input VAT (Dr GR/IR + VAT, Cr AP gross)', async () => {
        const tx = {
            ficoApDocument: {
                create: jest.fn().mockResolvedValue({ id: 'ap-document-vat' }),
            },
            ficoApOpenItem: { create: jest.fn().mockResolvedValue({ id: 'item-vat' }) },
            ficoApGrIrAllocation: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
            ficoAccountingAuditLog: { create: jest.fn() },
            mmSupplierInvoice: { update: jest.fn() },
        }
        const vatInvoice = {
            ...invoice,
            branchId: 'branch-1',
            taxCodeId: 'tax-vat-12',
            totalAmount: new Decimal(112),
            taxAmount: new Decimal(12),
            lines: [
                {
                    id: 'invoice-line-vat',
                    materialId: 'mat-1',
                    invoicedQuantity: new Decimal(100),
                    lineTotal: new Decimal(112),
                    taxAmount: new Decimal(12),
                    purchaseOrderLine: { id: 'pol-1', costCenterId: 'cc-1', projectId: null },
                    receipts: [
                        {
                            goodsReceiptLineId: 'gr-line-vat',
                            allocatedQuantity: new Decimal(100),
                            goodsReceiptLine: {
                                unitCost: new Decimal(1),
                                quantity: new Decimal(100),
                                totalCost: new Decimal(100),
                            },
                        },
                    ],
                },
            ],
        }
        const prisma: any = {
            mmSupplierInvoice: {
                findUnique: jest.fn().mockResolvedValue(vatInvoice),
                findFirst: jest.fn().mockResolvedValue(null),
            },
            ficoApDocument: {
                findUnique: jest.fn().mockResolvedValue(null),
                findFirst: jest.fn().mockResolvedValue(null),
            },
            ficoSupplierCompanyAccount: { findUnique: jest.fn().mockResolvedValue(null) },
            ficoGlAccount: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 'ap-recon',
                    accountCode: '210000',
                    accountName: 'Trade payables',
                    accountType: 'LIABILITY',
                    isReconciliationAccount: true,
                    reconciliationType: 'AP',
                }),
            },
            ficoTaxCode: {
                findFirst: jest.fn().mockResolvedValue({
                    id: 'tax-vat-12',
                    code: 'VAT12',
                    taxType: 'VAT',
                    calculationMethod: 'TAX_EXCLUSIVE',
                    roundingMethod: 'HALF_UP',
                    roundingLevel: 'DOCUMENT',
                    decimalPrecision: 2,
                    isRecoverable: true,
                    inputTaxGlAccountId: 'input-vat',
                    nonRecoverableTaxGlAccountId: null,
                    taxRates: [
                        {
                            rate: new Decimal(12),
                            rateUnit: 'PERCENT',
                        },
                    ],
                }),
            },
            $queryRawUnsafe: jest.fn().mockResolvedValue([{ ok: false }]),
        }
        const resolution = {
            resolve: jest.fn(async (input: { transactionKeyCode?: string }) => {
                if (input.transactionKeyCode === 'SUPPLIER_RECON') {
                    return {
                        debitLines: [],
                        creditLines: [{ glAccountId: 'ap-recon', accountCode: '210000' }],
                    }
                }
                if (input.transactionKeyCode === 'SUPPLIER_INVOICE') {
                    return {
                        debitLines: [{ glAccountId: 'grir', accountCode: '220000' }],
                        creditLines: [],
                    }
                }
                if (input.transactionKeyCode === 'PURCHASE_VARIANCE') {
                    return {
                        debitLines: [{ glAccountId: 'ppv', accountCode: '510000' }],
                        creditLines: [],
                    }
                }
                return { debitLines: [], creditLines: [] }
            }),
        }
        const journal = {
            postAutomaticJournal: jest.fn(async (request: any) => {
                await request.afterPersist(tx, {
                    id: 'journal-vat',
                    documentNumber: 'SI-VAT-001',
                    postedAt: new Date('2026-11-25T00:00:00.000Z'),
                })
                return {
                    journalEntryId: 'journal-vat',
                    documentNumber: 'SI-VAT-001',
                    postedAt: new Date('2026-11-25T00:00:00.000Z'),
                    created: true,
                    duplicate: false,
                }
            }),
        }
        const service = new FicoAccountsPayableService(
            prisma,
            { assertAccess: jest.fn() } as any,
            resolution as any,
            { assertAccountPostable: jest.fn().mockResolvedValue({}) } as any,
            journal as any,
            {
                calculate: jest.fn().mockReturnValue({
                    taxAmount: '12',
                    netAmount: '100',
                }),
            } as any,
            { applyInvoiceAllocations: jest.fn().mockResolvedValue([]) } as any,
        )

        await service.postMatchedSupplierInvoice({
            schemaVersion: 'v2',
            eventType: 'SupplierInvoiceMatched',
            companyId: 'company-1',
            postingDate: '2026-11-25T00:00:00.000Z',
            transactionDate: '2026-11-25T00:00:00.000Z',
            currencyCode: 'PHP',
            documentType: 'SUPPLIER_INVOICE',
            documentId: 'invoice-1',
            sourceModule: 'THREE_WAY_MATCH',
            accountingEffects: ['GRIR_ACCRUAL'],
            lines: [],
            financiallyRelevant: true,
            mmAccountingEventId: 'event-vat',
        })

        const request = journal.postAutomaticJournal.mock.calls[0][0]
        expect(request.lines).toEqual([
            expect.objectContaining({
                glAccountId: 'grir',
                debit: new Decimal(100),
                credit: new Decimal(0),
                branchId: 'branch-1',
                costCenterId: 'cc-1',
            }),
            expect.objectContaining({
                glAccountId: 'input-vat',
                debit: new Decimal(12),
                credit: new Decimal(0),
            }),
            expect.objectContaining({
                glAccountId: 'ap-recon',
                debit: new Decimal(0),
                credit: new Decimal(112),
            }),
        ])
        expect(tx.ficoApOpenItem.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    originalAmount: new Decimal(112),
                    openAmount: new Decimal(112),
                    status: 'OPEN',
                }),
            }),
        )
        expect(tx.mmSupplierInvoice.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    postingStatus: 'POSTED',
                    settlementStatus: 'OPEN',
                    lifecycleStatus: 'POSTED',
                }),
            }),
        )
    })

    it('rejects THREE_WAY PO invoices without GR allocations (no invented GR/IR)', async () => {
        const prisma: any = {
            mmSupplierInvoice: {
                findUnique: jest.fn().mockResolvedValue({
                    ...invoice,
                    lines: [
                        {
                            id: 'invoice-line-3',
                            invoicedQuantity: new Decimal(10),
                            lineTotal: new Decimal(100),
                            taxAmount: new Decimal(0),
                            receipts: [],
                        },
                    ],
                }),
                findFirst: jest.fn().mockResolvedValue(null),
            },
            ficoApDocument: {
                findUnique: jest.fn().mockResolvedValue(null),
                findFirst: jest.fn().mockResolvedValue(null),
            },
            ficoSupplierCompanyAccount: { findUnique: jest.fn().mockResolvedValue(null) },
            ficoGlAccount: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 'ap-recon',
                    accountCode: '210000',
                    accountName: 'Trade payables',
                    accountType: 'LIABILITY',
                    isReconciliationAccount: true,
                    reconciliationType: 'AP',
                }),
            },
            $queryRawUnsafe: jest.fn().mockResolvedValue([{ ok: false }]),
        }
        const resolution = {
            resolve: jest.fn().mockResolvedValue({
                debitLines: [],
                creditLines: [{ glAccountId: 'ap-recon', accountCode: '210000' }],
            }),
        }
        const service = new FicoAccountsPayableService(
            prisma,
            { assertAccess: jest.fn() } as any,
            resolution as any,
            { assertAccountPostable: jest.fn().mockResolvedValue({}) } as any,
            { postAutomaticJournal: jest.fn() } as any,
            { calculate: jest.fn() } as any,
            { applyInvoiceAllocations: jest.fn() } as any,
        )

        await expect(
            service.postMatchedSupplierInvoice({
                eventType: 'SupplierInvoiceMatched',
                companyId: 'company-1',
                documentId: 'invoice-1',
                currencyCode: 'PHP',
            } as any),
        ).rejects.toThrow(/goods receipt allocations/i)
    })
})
