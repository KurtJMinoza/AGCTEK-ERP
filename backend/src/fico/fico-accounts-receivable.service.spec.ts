import { BadRequestException } from '@nestjs/common'
import { Decimal } from '@prisma/client/runtime/library'
import { FicoAccountsReceivableService } from './fico-accounts-receivable.service'

describe('FicoAccountsReceivableService', () => {
    const invoice = {
        id: 'inv-1',
        invoiceNumber: 'INV-0001',
        companyId: 'company-1',
        salesOrderId: 'so-1',
        status: 'ISSUED',
        currency: 'PHP',
        totalAmount: new Decimal(112),
        issuedAt: new Date('2026-11-01T00:00:00.000Z'),
        paidAt: null as Date | null,
        salesOrder: {
            id: 'so-1',
            orderNumber: 'SO-1',
            channel: 'STANDARD',
            customerId: 'cust-1',
            customerName: 'Acme',
            lines: [{ taxAmount: new Decimal(12) }],
        },
    }

    function buildService(overrides?: {
        prisma?: Record<string, unknown>
        journal?: { postAutomaticJournal: jest.Mock }
        resolution?: { resolveDetermination: jest.Mock }
        access?: { assertAccess: jest.Mock }
    }) {
        const tx = {
            ficoArDocument: {
                create: jest.fn().mockResolvedValue({ id: 'ar-doc-1' }),
                update: jest.fn(),
            },
            ficoArOpenItem: {
                create: jest.fn().mockResolvedValue({ id: 'ar-item-1' }),
                update: jest.fn(),
            },
            ficoAccountingAuditLog: { create: jest.fn() },
        }
        const prisma: any = {
            ficoArDocument: {
                findUnique: jest.fn().mockResolvedValue(null),
                create: tx.ficoArDocument.create,
                update: tx.ficoArDocument.update,
            },
            sdSalesInvoice: {
                findUnique: jest.fn().mockResolvedValue(invoice),
            },
            sdSalesOrder: {
                findUnique: jest.fn().mockResolvedValue(null),
            },
            sdCustomer: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 'cust-1',
                    customerNumber: 'C-1',
                    companyName: 'Acme',
                }),
            },
            mmAccountingEvent: { findUnique: jest.fn().mockResolvedValue(null) },
            sdPosReceivable: {
                findFirst: jest.fn().mockResolvedValue(null),
                findMany: jest.fn().mockResolvedValue([]),
            },
            sdPosCollection: {
                findUnique: jest.fn().mockResolvedValue(null),
            },
            ficoJournalEntry: {
                findUnique: jest.fn().mockResolvedValue(null),
            },
            ficoArPayment: {
                findUnique: jest.fn().mockResolvedValue(null),
            },
            ficoCompanyAccountingSettings: {
                findFirst: jest.fn().mockResolvedValue({
                    chartOfAccountsId: 'coa-1',
                    defaultReceivableAccountId: 'ar-gl',
                    defaultSalesRevenueAccountId: 'rev-gl',
                    defaultTaxOutputAccountId: 'tax-gl',
                    defaultCashAccountId: 'cash-gl',
                }),
            },
            ficoGlAccount: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 'ar-gl',
                    accountCode: '1100',
                    accountName: 'Trade receivables',
                }),
            },
            ficoArOpenItem: {
                findMany: jest.fn().mockResolvedValue([]),
                create: tx.ficoArOpenItem.create,
                update: jest.fn(),
            },
            $transaction: jest.fn(async (fn: (txClient: typeof tx) => Promise<unknown>) =>
                fn(tx),
            ),
            ...overrides?.prisma,
        }
        if (!(prisma as { $transaction?: unknown }).$transaction) {
            prisma.$transaction = jest.fn(
                async (fn: (txClient: typeof tx) => Promise<unknown>) => fn(tx),
            )
        }
        const journal = overrides?.journal ?? {
            postAutomaticJournal: jest.fn(async (request: any) => {
                await request.afterPersist(tx, {
                    id: 'journal-1',
                    documentNumber: 'AR-000001',
                    postedAt: new Date('2026-11-01T00:00:00.000Z'),
                })
                return {
                    journalEntryId: 'journal-1',
                    documentNumber: 'AR-000001',
                    postedAt: new Date('2026-11-01T00:00:00.000Z'),
                    created: true,
                    duplicate: false,
                }
            }),
        }
        const resolution = overrides?.resolution ?? {
            resolveDetermination: jest.fn().mockRejectedValue(new Error('no rule')),
        }
        const access = overrides?.access ?? { assertAccess: jest.fn() }
        const postingValidation = { validatePosting: jest.fn() }
        const sdPosting = {
            isSdAccountingPayload: jest.fn().mockReturnValue(false),
            resolveFlatLines: jest.fn().mockResolvedValue([]),
        }
        const treasuryPayment = { resolvePaymentAccount: jest.fn() }
        const paymentAttachments = { saveAttachment: jest.fn() }
        const service = new FicoAccountsReceivableService(
            prisma,
            access as any,
            resolution as any,
            postingValidation as any,
            journal as any,
            sdPosting as any,
            treasuryPayment as any,
            paymentAttachments as any,
            {} as any,
        )
        return { service, prisma, journal, tx, access }
    }

    it('rejects ordinary collection allocations that exceed the received collection before posting', async () => {
        const { service, journal } = buildService()
        await expect(service.postCollection({
            companyId: 'company-1',
            customerId: 'cust-1',
            paymentDate: '2026-12-07',
            currencyCode: 'PHP',
            totalAmount: 20000,
            allocations: [
                { openItemId: 'invoice-1', amount: 20000 },
                { openItemId: 'invoice-2', amount: 20000 },
            ],
        }, undefined)).rejects.toThrow('Collection allocations exceed the total amount.')
        expect(journal.postAutomaticJournal).not.toHaveBeenCalled()
    })

    it('requires marketplace receivables to use the marketplace payout workflow', async () => {
        const { service, journal, prisma } = buildService({
            prisma: {
                ficoArOpenItem: {
                    findMany: jest.fn().mockResolvedValue([{ id: 'marketplace-item-1' }]),
                },
            },
        })

        await expect(service.postCollection({
            companyId: 'company-1',
            customerId: 'marketplace-customer',
            paymentDate: '2026-12-09',
            currencyCode: 'PHP',
            totalAmount: 5000,
            allocations: [{ openItemId: 'marketplace-item-1', amount: 5000 }],
        }, undefined)).rejects.toThrow('Marketplace receivables can only be cleared through Record Marketplace Payout')

        expect(prisma.ficoArOpenItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ itemType: 'MARKETPLACE_RECEIVABLE' }),
        }))
        expect(journal.postAutomaticJournal).not.toHaveBeenCalled()
    })

    it('attaches marketplace revenue as an OPEN receivable with zero cleared and does not create a collection', async () => {
        const arDocumentCreate = jest.fn().mockResolvedValue({ id: 'marketplace-ar-doc' })
        const arOpenItemCreate = jest.fn().mockResolvedValue({ id: 'marketplace-ar-item' })
        const transactionClient = {
            ficoArDocument: { create: arDocumentCreate },
            ficoArOpenItem: { create: arOpenItemCreate },
            ficoAccountingAuditLog: { create: jest.fn() },
        }
        const { service, prisma } = buildService({
            prisma: {
                ficoArDocument: {
                    findUnique: jest.fn().mockResolvedValue(null),
                    findMany: jest.fn().mockResolvedValue([]),
                },
                sdExtPlatformTransaction: {
                    findUnique: jest.fn().mockResolvedValue({
                        id: 'ept-25',
                        companyId: 'company-1',
                        transactionNumber: 'EPT-000025',
                        grandTotal: new Decimal(5000),
                        currency: 'PHP',
                        transactionDate: new Date('2026-12-09T00:00:00.000Z'),
                        salesSource: { code: 'SHOPEE', name: 'Shopee', counterpartyCustomerId: 'marketplace-customer' },
                        shop: null,
                        lines: [{ taxAmount: new Decimal(0) }],
                    }),
                },
                sdCustomer: {
                    findFirst: jest.fn().mockResolvedValue({
                        id: 'marketplace-customer',
                        ficoCustomerCompanyAccounts: [{ id: 'marketplace-customer-company', reconciliationAccountId: 'ar-gl' }],
                    }),
                },
                ficoCustomerCompanyAccount: {
                    findUnique: jest.fn().mockResolvedValue({
                        id: 'marketplace-customer-company',
                        reconciliationAccountId: 'ar-gl',
                        paymentTerms: { dueDays: 30 },
                        postingBlocked: false,
                        status: 'ACTIVE',
                    }),
                },
                ficoJournalEntry: {
                    findUnique: jest.fn().mockResolvedValue({
                        id: 'revenue-je',
                        companyId: 'company-1',
                        postingDate: new Date('2026-12-09T00:00:00.000Z'),
                        documentDate: new Date('2026-12-09T00:00:00.000Z'),
                        currencyCode: 'PHP',
                        status: 'POSTED',
                        lines: [{ glAccountId: 'ar-gl', debitAmount: new Decimal(5000), creditAmount: new Decimal(0) }],
                    }),
                },
                ficoGlAccount: {
                    findUnique: jest.fn().mockResolvedValue({ id: 'ar-gl', accountCode: '1100' }),
                },
                $transaction: jest.fn(async (fn: (tx: typeof transactionClient) => Promise<unknown>) => fn(transactionClient)),
            },
        })
        const internalService = service as unknown as {
            recalculateCreditExposure: jest.Mock
        }
        jest.spyOn(internalService, 'recalculateCreditExposure').mockResolvedValue(undefined)

        await service.registerMarketplaceReceivableFromJournal({
            companyId: 'company-1',
            transactionId: 'ept-25',
            journalEntryId: 'revenue-je',
        })

        expect(arOpenItemCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                itemType: 'MARKETPLACE_RECEIVABLE',
                originalAmount: new Decimal(5000),
                settledAmount: new Decimal(0),
                openAmount: new Decimal(5000),
                status: 'OPEN',
            }),
        }))
        expect(prisma.ficoArPayment.create).toBeUndefined()
    })

    it('closes a reversed marketplace sale through a non-cash SALES_REVERSAL clearing', async () => {
        const originalDocument = {
            id: 'ar-marketplace-26',
            companyId: 'company-1',
            customerId: 'marketplace-customer',
            journalEntryId: 'ps-2026-000024',
            referenceNumber: 'EPT-000026',
            currencyCode: 'PHP',
            netAmount: new Decimal(5000),
            taxAmount: new Decimal(0),
            grossAmount: new Decimal(5000),
            receivableAmount: new Decimal(5000),
            reconciliationAccountId: 'ar-gl',
            reconciliationAccountCode: '1100',
            reversalReason: 'Payment problem',
            openItem: {
                id: 'ar-open-26',
                originalAmount: new Decimal(5000),
                openAmount: new Decimal(5000),
            },
            sourceExtPlatformTransaction: { transactionNumber: 'EPT-000026' },
        }
        const { service, prisma, tx } = buildService({
            prisma: {
                ficoArDocument: {
                    findFirst: jest.fn().mockResolvedValue(originalDocument),
                },
                ficoJournalEntry: {
                    findFirst: jest.fn().mockResolvedValue({
                        id: 'sr-2026-000013',
                        documentNumber: 'SR-2026-000013',
                        postingDate: new Date('2026-12-09T00:00:00.000Z'),
                        documentDate: new Date('2026-12-09T00:00:00.000Z'),
                    }),
                },
                ficoArClearing: {
                    findUnique: jest.fn().mockResolvedValue(null),
                },
                ficoArPaymentAllocation: {
                    findMany: jest.fn().mockResolvedValue([]),
                },
                ficoArClearingLine: {
                    findMany: jest.fn().mockResolvedValue([]),
                },
                ficoArMarketplaceFeeDeduction: {
                    findMany: jest.fn().mockResolvedValue([]),
                },
            },
        })
        const clearingCreate = jest.fn().mockResolvedValue({ id: 'clearing-26' })
        const clearingLineCreate = jest.fn().mockResolvedValue({ id: 'clearing-line-26' })
        const txAny = tx as unknown as {
            ficoArClearing: { create: jest.Mock }
            ficoArClearingLine: { create: jest.Mock; findMany: jest.Mock }
            ficoArPaymentAllocation: { findMany: jest.Mock }
            ficoArOpenItem: { update: jest.Mock }
        }
        txAny.ficoArClearing = { create: clearingCreate }
        txAny.ficoArClearingLine = {
            create: clearingLineCreate,
            findMany: jest.fn().mockResolvedValue([]),
        }
        txAny.ficoArPaymentAllocation = { findMany: jest.fn().mockResolvedValue([]) }
        txAny.ficoArOpenItem.update = jest.fn().mockResolvedValue({})
        const internalService = service as unknown as {
            recalculateCreditExposure: (companyId: string, customerId: string) => Promise<void>
        }
        jest.spyOn(internalService, 'recalculateCreditExposure').mockResolvedValue(undefined)

        const result = await service.reconcileExternalPlatformSalesReversal({
            companyId: 'company-1',
            transactionId: 'ept-26',
            reversalJournalEntryId: 'sr-2026-000013',
            actorId: 'finance-user',
            reason: 'Payment problem',
        })

        expect(result).toMatchObject({
            created: true,
            reasonCode: 'SALES_REVERSAL',
            reversalDocumentNumber: 'SR-2026-000013',
        })
        expect(clearingCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ reasonCode: 'SALES_REVERSAL', totalAmount: new Decimal(5000) }),
        }))
        expect(clearingLineCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ debitOpenItemId: 'ar-open-26', amount: new Decimal(5000) }),
        }))
        const paymentDelegate = prisma as unknown as {
            ficoArPayment: { findUnique: jest.Mock }
        }
        expect(paymentDelegate.ficoArPayment.findUnique).not.toHaveBeenCalled()
        expect(tx.ficoArDocument.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'REVERSED', reversalJournalEntryId: 'sr-2026-000013' }),
        }))
    })

    it('posts an issued sales invoice through the journal and creates AR open-item state', async () => {
        const { service, journal, tx } = buildService()

        await expect(
            service.postIssuedSalesInvoice({
                schemaVersion: 'v2',
                eventType: 'SalesInvoiceIssued',
                companyId: 'company-1',
                postingDate: '2026-11-01T00:00:00.000Z',
                transactionDate: '2026-11-01T00:00:00.000Z',
                currencyCode: 'PHP',
                documentType: 'SALES_INVOICE',
                documentId: 'inv-1',
                sourceModule: 'SD',
                accountingEffects: [],
                lines: [],
                financiallyRelevant: true,
                mmAccountingEventId: 'event-1',
                idempotencyKey: 'sales-invoice-ar:inv-1',
            }),
        ).resolves.toEqual({
            created: true,
            duplicate: false,
            journalEntryId: 'journal-1',
        })

        const request = journal.postAutomaticJournal.mock.calls[0][0]
        expect(request.subledgerPosting).toBe('AR')
        expect(request.sourceModule).toBe('AR')
        expect(request.lines).toEqual([
            expect.objectContaining({
                glAccountId: 'ar-gl',
                debit: new Decimal(112),
                credit: new Decimal(0),
            }),
            expect.objectContaining({
                glAccountId: 'rev-gl',
                debit: new Decimal(0),
                credit: new Decimal(100),
            }),
            expect.objectContaining({
                glAccountId: 'tax-gl',
                debit: new Decimal(0),
                credit: new Decimal(12),
            }),
        ])
        expect(tx.ficoArDocument.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    sourceSalesInvoiceId: 'inv-1',
                    journalEntryId: 'journal-1',
                    receivableAmount: new Decimal(112),
                }),
            }),
        )
        expect(tx.ficoArOpenItem.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    status: 'OPEN',
                    direction: 'DEBIT',
                    dueDate: new Date('2026-12-01T00:00:00.000Z'),
                }),
            }),
        )
    })

    it('replays the issued event as a duplicate without a second document', async () => {
        const { service, journal } = buildService({
            prisma: {
                ficoArDocument: {
                    findUnique: jest.fn().mockResolvedValue({
                        id: 'ar-doc-1',
                        status: 'POSTED',
                        journalEntryId: 'journal-1',
                    }),
                },
            },
        })

        await expect(
            service.postIssuedSalesInvoice({
                schemaVersion: 'v2',
                eventType: 'SalesInvoiceIssued',
                companyId: 'company-1',
                postingDate: '2026-11-01T00:00:00.000Z',
                transactionDate: '2026-11-01T00:00:00.000Z',
                currencyCode: 'PHP',
                documentType: 'SALES_INVOICE',
                documentId: 'inv-1',
                sourceModule: 'SD',
                accountingEffects: [],
                lines: [],
                financiallyRelevant: true,
            }),
        ).resolves.toEqual({
            created: false,
            duplicate: true,
            journalEntryId: 'journal-1',
        })
        expect(journal.postAutomaticJournal).not.toHaveBeenCalled()
    })

    it('skips POS-owned orders so AR does not double-post with POS revenue', async () => {
        const { service, journal } = buildService({
            prisma: {
                sdSalesInvoice: {
                    findUnique: jest.fn().mockResolvedValue({
                        ...invoice,
                        salesOrder: { ...invoice.salesOrder, channel: 'POS' },
                    }),
                },
            },
        })

        await expect(
            service.postIssuedSalesInvoice({
                schemaVersion: 'v2',
                eventType: 'SalesInvoiceIssued',
                companyId: 'company-1',
                postingDate: '2026-11-01T00:00:00.000Z',
                transactionDate: '2026-11-01T00:00:00.000Z',
                currencyCode: 'PHP',
                documentType: 'SALES_INVOICE',
                documentId: 'inv-1',
                sourceModule: 'SD',
                accountingEffects: [],
                lines: [],
                financiallyRelevant: true,
            }),
        ).resolves.toMatchObject({
            created: false,
            skipped: true,
        })
        expect(journal.postAutomaticJournal).not.toHaveBeenCalled()
    })

    it('clears the open item and posts Dr cash / Cr AR on SalesInvoicePaid', async () => {
        const openItem = {
            id: 'ar-item-1',
            openAmount: new Decimal(112),
            status: 'OPEN',
            reconciliationAccountId: 'ar-gl',
        }
        const document = {
            id: 'ar-doc-1',
            companyId: 'company-1',
            referenceNumber: 'INV-0001',
            status: 'POSTED',
            currencyCode: 'PHP',
            journalEntryId: 'journal-issue',
            clearingJournalEntryId: null,
            reconciliationAccountId: 'ar-gl',
            openItem,
        }
        const { service, journal, tx, prisma } = buildService({
            prisma: {
                ficoArDocument: {
                    findUnique: jest.fn().mockResolvedValue(document),
                },
                sdSalesInvoice: {
                    findUnique: jest.fn().mockResolvedValue({
                        ...invoice,
                        status: 'PAID',
                        paidAt: new Date('2026-11-15T00:00:00.000Z'),
                    }),
                },
            },
        })

        await expect(
            service.clearPaidSalesInvoice({
                schemaVersion: 'v2',
                eventType: 'SalesInvoicePaid',
                companyId: 'company-1',
                postingDate: '2026-11-15T00:00:00.000Z',
                transactionDate: '2026-11-15T00:00:00.000Z',
                currencyCode: 'PHP',
                documentType: 'SALES_INVOICE',
                documentId: 'inv-1',
                sourceModule: 'SD',
                accountingEffects: [],
                lines: [],
                financiallyRelevant: true,
                idempotencyKey: 'sales-invoice-ar-clear:inv-1',
            }),
        ).resolves.toEqual({
            created: true,
            duplicate: false,
            journalEntryId: 'journal-1',
        })

        const request = journal.postAutomaticJournal.mock.calls[0][0]
        expect(request.lines).toEqual([
            expect.objectContaining({
                glAccountId: 'cash-gl',
                debit: new Decimal(112),
            }),
            expect.objectContaining({
                glAccountId: 'ar-gl',
                credit: new Decimal(112),
            }),
        ])
        expect(tx.ficoArOpenItem.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    openAmount: new Decimal(0),
                    status: 'CLEARED',
                }),
            }),
        )
        expect(prisma.ficoArDocument.findUnique).toHaveBeenCalled()
    })

    it('ages open items into CURRENT / D1_30 / D90_PLUS buckets', async () => {
        const asOf = '2026-12-01T00:00:00.000Z'
        const { service, prisma, access } = buildService({
            prisma: {
                ficoArOpenItem: {
                    findMany: jest.fn().mockResolvedValue([
                        {
                            id: '1',
                            openAmount: new Decimal(10),
                            dueDate: new Date('2026-12-01T00:00:00.000Z'),
                            baselineDate: new Date('2026-11-01T00:00:00.000Z'),
                            customer: { id: 'c1', customerNumber: 'C1', companyName: 'A' },
                            document: {
                                id: 'd1',
                                referenceNumber: 'INV-1',
                                sourceSalesInvoice: { id: 'i1', invoiceNumber: 'INV-1' },
                                journalEntry: { id: 'j1', documentNumber: 'AR-1' },
                            },
                            reconciliationAccount: null,
                        },
                        {
                            id: '2',
                            openAmount: new Decimal(20),
                            dueDate: new Date('2026-11-01T00:00:00.000Z'),
                            baselineDate: new Date('2026-10-01T00:00:00.000Z'),
                            customer: { id: 'c2', customerNumber: 'C2', companyName: 'B' },
                            document: {
                                id: 'd2',
                                referenceNumber: 'INV-2',
                                sourceSalesInvoice: { id: 'i2', invoiceNumber: 'INV-2' },
                                journalEntry: { id: 'j2', documentNumber: 'AR-2' },
                            },
                            reconciliationAccount: null,
                        },
                        {
                            id: '3',
                            openAmount: new Decimal(30),
                            dueDate: new Date('2026-08-01T00:00:00.000Z'),
                            baselineDate: new Date('2026-07-01T00:00:00.000Z'),
                            customer: { id: 'c3', customerNumber: 'C3', companyName: 'C' },
                            document: {
                                id: 'd3',
                                referenceNumber: 'INV-3',
                                sourceSalesInvoice: { id: 'i3', invoiceNumber: 'INV-3' },
                                journalEntry: { id: 'j3', documentNumber: 'AR-3' },
                            },
                            reconciliationAccount: null,
                        },
                    ]),
                },
            },
        })

        const aging = await service.getAging('company-1', asOf, {
            id: 'user-1',
            role: 'accountant',
        } as any)

        expect(access.assertAccess).toHaveBeenCalled()
        expect(aging.buckets.current.toString()).toBe('10')
        expect(aging.buckets.days1To30.toString()).toBe('20')
        expect(aging.buckets.over90.toString()).toBe('30')
        expect(prisma.ficoArOpenItem.findMany).toHaveBeenCalled()
    })

    it('denies company-scoped list access when the access guard rejects', async () => {
        const access = {
            assertAccess: jest.fn().mockRejectedValue(new BadRequestException('denied')),
        }
        const { service } = buildService({ access })

        await expect(
            service.listOpenItems(
                { companyId: 'company-1' },
                { id: 'user-1', role: 'accountant' } as any,
            ),
        ).rejects.toBeInstanceOf(BadRequestException)
        expect(access.assertAccess).toHaveBeenCalled()
    })

    it('includes cleared AR items when the cleared status filter is selected', async () => {
        const findMany = jest.fn().mockResolvedValue([])
        const { service } = buildService({
            prisma: { ficoArOpenItem: { findMany } },
        })

        await service.listOpenItems(
            { companyId: 'company-1', status: 'CLEARED' } as Parameters<typeof service.listOpenItems>[0],
            { id: 'user-1', role: 'accountant' } as Parameters<typeof service.listOpenItems>[1],
        )

        expect(findMany.mock.calls[0][0].where.status).toBe('CLEARED')
        expect(findMany.mock.calls[0][0].where).not.toHaveProperty('openAmount')
    })

    it('does not allow duplicate marketplace allocations to over-clear one AR item', async () => {
        const item = {
            id: 'marketplace-item-1',
            companyId: 'company-1',
            customerId: 'marketplace-customer',
            itemType: 'MARKETPLACE_RECEIVABLE',
            direction: 'DEBIT',
            status: 'OPEN',
            openAmount: new Decimal(100),
            originalAmount: new Decimal(100),
        }
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([]),
            ficoArOpenItem: { findMany: jest.fn().mockResolvedValue([item]) },
            ficoArPayment: { create: jest.fn() },
            ficoArPaymentAllocation: { create: jest.fn() },
            ficoAccountingAuditLog: { create: jest.fn() },
        }
        const journal = {
            postAutomaticJournal: jest.fn(async (request: {
                afterPersist: (transaction: typeof tx, entry: { id: string }) => Promise<unknown>
            }) => {
                await request.afterPersist(tx, { id: 'marketplace-journal-1' })
                return {
                    journalEntryId: 'marketplace-journal-1',
                    created: true,
                    duplicate: false,
                }
            }),
        }
        const { service } = buildService({ journal })

        await expect(service.postMarketplaceSettlementCollection({
            companyId: 'company-1',
            customerId: 'marketplace-customer',
            settlementId: 'settlement-1',
            paymentDate: new Date('2026-12-09T00:00:00.000Z'),
            postingDate: new Date('2026-12-09T00:00:00.000Z'),
            currencyCode: 'PHP',
            totalAmount: 150,
            idempotencyKey: 'marketplace-settlement-1',
            allocations: [
                { openItemId: item.id, amount: 75 },
                { openItemId: item.id, amount: 75 },
            ],
            lines: [{ glAccountId: 'bank-gl', debit: new Decimal(150), credit: new Decimal(0) }],
        } as Parameters<typeof service.postMarketplaceSettlementCollection>[0])).rejects.toThrow(
            'Payout and deductions cannot clear more than the open marketplace receivable after fees already recognized at confirmation.',
        )
        expect(tx.ficoArPayment.create).not.toHaveBeenCalled()
    })

    it('attaches a POS charge open item to the existing revenue journal without posting GL', async () => {
        const { service, journal, tx, prisma } = buildService({
            prisma: {
                ficoArDocument: {
                    findUnique: jest.fn().mockResolvedValue(null),
                },
                sdSalesOrder: {
                    findUnique: jest.fn().mockResolvedValue({
                        id: 'so-pos-1',
                        orderNumber: 'POS-000007',
                        companyId: 'company-1',
                        customerId: 'cust-1',
                        currency: 'PHP',
                        totalAmount: new Decimal(3000),
                        taxAmount: new Decimal(321.43),
                        outstandingBalance: new Decimal(3000),
                        dueDate: new Date('2026-12-03T00:00:00.000Z'),
                        createdAt: new Date('2026-11-26T00:00:00.000Z'),
                        lines: [{ taxAmount: new Decimal(321.43) }],
                    }),
                },
                sdPosReceivable: {
                    findFirst: jest.fn().mockResolvedValue({
                        id: 'recv-1',
                        originalAmount: new Decimal(3000),
                        balance: new Decimal(3000),
                        dueDate: new Date('2026-12-03T00:00:00.000Z'),
                        status: 'OPEN',
                    }),
                },
                ficoJournalEntry: {
                    findUnique: jest.fn().mockResolvedValue({
                        id: 'pos-journal-1',
                        companyId: 'company-1',
                        postingDate: new Date('2026-11-26T00:00:00.000Z'),
                        documentDate: new Date('2026-11-26T00:00:00.000Z'),
                        currencyCode: 'PHP',
                        status: 'POSTED',
                        lines: [
                            {
                                glAccountId: 'ar-gl',
                                debitAmount: new Decimal(3000),
                                creditAmount: new Decimal(0),
                            },
                        ],
                    }),
                },
            },
        })

        await expect(
            service.registerPosChargeOpenItemFromJournal({
                companyId: 'company-1',
                salesOrderId: 'so-pos-1',
                journalEntryId: 'pos-journal-1',
                outstandingBalance: '3000',
            }),
        ).resolves.toEqual({
            created: true,
            duplicate: false,
            journalEntryId: 'pos-journal-1',
        })

        expect(journal.postAutomaticJournal).not.toHaveBeenCalled()
        expect(prisma.$transaction).toHaveBeenCalled()
        expect(tx.ficoArDocument.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    documentType: 'POS_CHARGE',
                    sourceSalesOrderId: 'so-pos-1',
                    sourcePosReceivableId: 'recv-1',
                    journalEntryId: 'pos-journal-1',
                    referenceNumber: 'POS-000007',
                    receivableAmount: new Decimal(3000),
                }),
            }),
        )
        expect(tx.ficoArOpenItem.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    itemType: 'POS_CHARGE',
                    status: 'OPEN',
                    openAmount: new Decimal(3000),
                }),
            }),
        )
    })

    it('replays POS charge attach as a duplicate when the order already has an AR document', async () => {
        const { service, journal } = buildService({
            prisma: {
                ficoArDocument: {
                    findUnique: jest.fn().mockResolvedValue({
                        id: 'ar-doc-pos',
                        journalEntryId: 'pos-journal-1',
                        status: 'POSTED',
                    }),
                },
            },
        })

        await expect(
            service.registerPosChargeOpenItemFromJournal({
                companyId: 'company-1',
                salesOrderId: 'so-pos-1',
                journalEntryId: 'pos-journal-1',
                outstandingBalance: '3000',
            }),
        ).resolves.toEqual({
            created: false,
            duplicate: true,
            journalEntryId: 'pos-journal-1',
        })
        expect(journal.postAutomaticJournal).not.toHaveBeenCalled()
    })

    it('reduces the POS AR open item on collection without posting a clearing journal', async () => {
        const openItem = {
            id: 'ar-item-pos',
            openAmount: new Decimal(3000),
            status: 'OPEN',
        }
        const document = {
            id: 'ar-doc-pos',
            status: 'POSTED',
            journalEntryId: 'pos-journal-1',
            clearingJournalEntryId: null,
            openItem,
        }
        const { service, journal, tx, prisma } = buildService({
            prisma: {
                sdPosCollection: {
                    findUnique: jest.fn().mockResolvedValue({
                        id: 'coll-1',
                        companyId: 'company-1',
                        salesOrderId: 'so-pos-1',
                        totalAmount: new Decimal(1000),
                        status: 'COMPLETED',
                        collectionNumber: 'COL-1',
                    }),
                },
                ficoArDocument: {
                    findUnique: jest.fn().mockResolvedValue(document),
                },
            },
        })

        await expect(
            service.applyPosCollectionToOpenItem({
                companyId: 'company-1',
                collectionId: 'coll-1',
                journalEntryId: 'pos-coll-journal-1',
                collectedAmount: '1000',
            }),
        ).resolves.toEqual({
            created: true,
            duplicate: false,
            journalEntryId: 'pos-coll-journal-1',
        })

        expect(journal.postAutomaticJournal).not.toHaveBeenCalled()
        expect(tx.ficoArOpenItem.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    openAmount: new Decimal(2000),
                    status: 'PARTIALLY_CLEARED',
                }),
            }),
        )
        expect(tx.ficoArDocument.update).not.toHaveBeenCalled()
        expect(prisma.$transaction).toHaveBeenCalled()
    })

    // --- main branch coverage (accounting event routing) ---
    it('does not claim AP supplier invoice events', () => {
        const service = new FicoAccountsReceivableService(
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            { isSdAccountingPayload: () => false, resolveFlatLines: jest.fn() } as never,
            { resolvePaymentAccount: jest.fn() } as never,
            {} as never,
            {} as never,
        )
        expect(
            service.supportsAccountingPayload({
                eventType: 'SupplierInvoiceMatched',
                sourceModule: 'MM',
            } as never),
        ).toBe(false)
    })

    it('skips subledger for fully settled POS sales', async () => {
        const journal = {
            createFromAccountingEvent: jest.fn().mockResolvedValue({
                created: true,
                duplicate: false,
                journalEntryId: 'j-1',
            }),
        }
        const service = new FicoAccountsReceivableService(
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            journal as never,
            {
                isSdAccountingPayload: () => true,
                resolveFlatLines: jest.fn(),
            } as never,
            { resolvePaymentAccount: jest.fn() } as never,
            {} as never,
            {} as never,
        )
        const result = await service.postFromAccountingEvent({
            eventType: 'PosSaleCompleted',
            outstandingBalance: '0',
            companyId: 'c1',
            postingDate: new Date().toISOString(),
            currencyCode: 'PHP',
            documentType: 'SALES_ORDER',
            documentId: 'so-1',
            sourceModule: 'SD',
        } as never)
        expect(journal.createFromAccountingEvent).toHaveBeenCalled()
        expect(result.journalEntryId).toBe('j-1')
    })

})
