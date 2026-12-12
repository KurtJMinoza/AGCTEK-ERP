import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common'
import PDFDocumentImport from 'pdfkit'
import { PrismaService } from '../prisma/prisma.service'
import { FicoCompanyAccessService } from './fico-company-access.service'
import type { AuthRequestUser } from '../auth/auth.decorator'
import { Decimal } from '@prisma/client/runtime/library'

const PDFDocument = PDFDocumentImport as unknown as new (
    options?: PDFKit.PDFDocumentOptions,
) => PDFKit.PDFDocument

type Actor = AuthRequestUser | undefined

function money(value: unknown) {
    return new Decimal((value as any)?.toString?.() ?? value ?? 0).toFixed(2)
}

function amountInWordsPhp(amount: string): string {
    const n = Math.floor(Number(amount))
    if (!Number.isFinite(n) || n < 0) return ''
    if (n === 0) return 'Zero Pesos Only'
    const ones = [
        '',
        'One',
        'Two',
        'Three',
        'Four',
        'Five',
        'Six',
        'Seven',
        'Eight',
        'Nine',
        'Ten',
        'Eleven',
        'Twelve',
        'Thirteen',
        'Fourteen',
        'Fifteen',
        'Sixteen',
        'Seventeen',
        'Eighteen',
        'Nineteen',
    ]
    const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']
    const chunk = (num: number): string => {
        if (num < 20) return ones[num]
        if (num < 100) return `${tens[Math.floor(num / 10)]}${num % 10 ? ` ${ones[num % 10]}` : ''}`
        return `${ones[Math.floor(num / 100)]} Hundred${num % 100 ? ` ${chunk(num % 100)}` : ''}`
    }
    const scales = ['', 'Thousand', 'Million', 'Billion']
    let remaining = n
    let scale = 0
    const parts: string[] = []
    while (remaining > 0 && scale < scales.length) {
        const group = remaining % 1000
        if (group) {
            parts.unshift(`${chunk(group)}${scales[scale] ? ` ${scales[scale]}` : ''}`)
        }
        remaining = Math.floor(remaining / 1000)
        scale += 1
    }
    return `${parts.join(' ')} Pesos Only`
}

/**
 * Read-only AP payment voucher / disbursement advice.
 * Reprinting never creates a payment or journal.
 */
@Injectable()
export class FicoApPaymentVoucherService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
    ) {}

    async renderPdf(paymentId: string, companyId: string, user: Actor): Promise<Buffer> {
        await this.access.assertAccess(user, companyId)
        const payment = await this.prisma.ficoApPayment.findFirst({
            where: { id: paymentId, companyId },
            include: {
                company: { select: { name: true, code: true } },
                supplier: {
                    select: {
                        supplierCode: true,
                        supplierName: true,
                        billingAddress: true,
                        shippingAddress: true,
                        country: true,
                        region: true,
                    },
                },
                branch: { select: { code: true, name: true } },
                paymentProposal: { select: { proposalNumber: true } },
                journalEntry: { select: { id: true, documentNumber: true, status: true } },
                allocations: {
                    include: {
                        openItem: {
                            include: {
                                document: {
                                    select: {
                                        referenceNumber: true,
                                        documentType: true,
                                        sourceSupplierInvoiceId: true,
                                    },
                                },
                            },
                        },
                    },
                },
            },
        })
        if (!payment) throw new NotFoundException('AP payment not found.')

        const isDraft =
            payment.executionStatus === 'DRAFT' ||
            payment.postingStatus === 'NOT_POSTED' ||
            payment.status === 'DRAFT'

        const doc = new PDFDocument({
            size: 'A4',
            margins: { top: 48, bottom: 56, left: 48, right: 48 },
            bufferPages: true,
            info: {
                Title: `Payment voucher ${payment.paymentNumber}`,
                Author: payment.company.name,
                Subject: isDraft ? 'DRAFT payment voucher' : 'Payment voucher',
            },
        })

        const chunks: Buffer[] = []
        const done = new Promise<Buffer>((resolve, reject) => {
            doc.on('data', (c: Buffer) => chunks.push(c))
            doc.on('end', () => resolve(Buffer.concat(chunks)))
            doc.on('error', reject)
        })

        const left = 48
        const width = doc.page.width - 96
        let y = 48

        doc.fontSize(16).fillColor('#111827').text(payment.company.name, left, y, { width })
        y = doc.y + 4
        doc.fontSize(11).fillColor('#6b7280').text('Supplier Payment Voucher', left, y)
        y = doc.y + 12

        if (isDraft) {
            doc.fontSize(18).fillColor('#b45309').text('DRAFT — NOT A POSTED PAYMENT', left, y, {
                width,
                align: 'center',
            })
            y = doc.y + 10
        }

        doc.fontSize(10).fillColor('#111827')
        const meta = [
            ['Voucher / payment no.', payment.paymentNumber],
            ['Payment date', payment.paymentDate.toISOString().slice(0, 10)],
            ['Posting date', payment.postingDate?.toISOString().slice(0, 10) ?? '—'],
            ['Method', payment.paymentMethodCode ?? '—'],
            ['Currency', payment.currencyCode],
            ['Proposal', payment.paymentProposal?.proposalNumber ?? '—'],
            ['Branch', payment.branch ? `${payment.branch.code} · ${payment.branch.name}` : '—'],
            ['Check no.', payment.checkNumber ?? '—'],
            ['Bank / txn ref.', payment.bankTransactionReference ?? payment.paymentReference ?? '—'],
            ['Execution', payment.executionStatus],
            ['Posting', payment.postingStatus],
            ['Bank recon', payment.bankReconStatus],
            ['Journal', payment.journalEntry?.documentNumber ?? '—'],
        ]
        for (const [label, value] of meta) {
            doc.text(`${label}:`, left, y, { continued: true, width: 140 })
            doc.text(` ${value}`, { width: width - 140 })
            y = doc.y + 2
        }

        y += 8
        doc.fontSize(11).text('Payee', left, y)
        y = doc.y + 4
        doc.fontSize(10).text(
            `${payment.supplier.supplierName} (${payment.supplier.supplierCode})`,
            left,
            y,
        )
        y = doc.y + 2
        const address = [
            payment.supplier.billingAddress || payment.supplier.shippingAddress,
            [payment.supplier.region, payment.supplier.country].filter(Boolean).join(', '),
        ]
            .filter(Boolean)
            .join('\n')
        if (address) {
            doc.fillColor('#374151').text(address, left, y, { width: width / 2 })
            y = doc.y + 8
        }

        y += 6
        doc.fillColor('#111827').fontSize(11).text('Invoice / open-item allocations', left, y)
        y = doc.y + 6
        doc.fontSize(9).fillColor('#6b7280')
        doc.text('Reference', left, y, { width: 180, continued: true })
        doc.text('Type', { width: 80, continued: true })
        doc.text('Status', { width: 70, continued: true })
        doc.text('Amount', { width: 100, align: 'right' })
        y = doc.y + 2
        doc
            .moveTo(left, y)
            .lineTo(left + width, y)
            .strokeColor('#d1d5db')
            .stroke()
        y += 4
        doc.fillColor('#111827').fontSize(9)
        for (const row of payment.allocations) {
            if (y > doc.page.height - 160) {
                doc.addPage()
                y = 48
            }
            const ref = row.openItem.document?.referenceNumber ?? row.openItemId.slice(0, 10)
            doc.text(ref, left, y, { width: 180, continued: true })
            doc.text(row.openItem.itemType, { width: 80, continued: true })
            doc.text(row.status, { width: 70, continued: true })
            doc.text(money(row.amount), { width: 100, align: 'right' })
            y = doc.y + 3
        }

        y += 10
        const totals: Array<[string, string]> = [
            ['Gross settlement', money(payment.totalAmount)],
            ['Allocated to invoices', money(payment.allocatedAmount)],
            ['On-account / advance', money(payment.onAccountAmount)],
            ['Discount', money(payment.discountAmount)],
            ['Withholding', money(payment.withholdingAmount)],
            ['Net disbursement', money(payment.netDisbursementAmount)],
        ]
        for (const [label, value] of totals) {
            doc.fontSize(10).text(label, left + width - 260, y, { width: 150, continued: true })
            doc.text(value, { width: 110, align: 'right' })
            y = doc.y + 2
        }

        y += 8
        doc
            .fontSize(10)
            .text(`Amount in words: ${amountInWordsPhp(money(payment.netDisbursementAmount))}`, left, y, {
                width,
            })
        y = doc.y + 16

        doc.fontSize(10).text('Accounting distribution', left, y)
        y = doc.y + 4
        doc
            .fontSize(9)
            .fillColor('#374151')
            .text(
                payment.journalEntry
                    ? `AP open-item clearing vs ${payment.settlementPattern === 'CLEARING_THEN_BANK' ? 'outgoing bank clearing' : 'cash/bank'} — journal ${payment.journalEntry.documentNumber}`
                    : 'No journal posted yet (draft / not posted).',
                left,
                y,
                { width },
            )
        y = doc.y + 20

        const sigWidth = (width - 24) / 3
        const labels = ['Prepared by', 'Reviewed by', 'Approved by']
        labels.forEach((label, i) => {
            const x = left + i * (sigWidth + 12)
            doc.fillColor('#111827').fontSize(9).text(label, x, y)
            doc
                .moveTo(x, y + 40)
                .lineTo(x + sigWidth, y + 40)
                .strokeColor('#9ca3af')
                .stroke()
            doc.fontSize(8).fillColor('#6b7280').text('Signature / date', x, y + 44)
        })
        y += 80
        doc.fillColor('#111827').fontSize(9).text('Payment acknowledgment', left, y)
        doc
            .moveTo(left, y + 40)
            .lineTo(left + width, y + 40)
            .strokeColor('#9ca3af')
            .stroke()
        doc
            .fontSize(8)
            .fillColor('#6b7280')
            .text('Received by / date — supporting documents attached as applicable.', left, y + 44)

        const pages = doc.bufferedPageRange()
        for (let i = 0; i < pages.count; i += 1) {
            doc.switchToPage(i)
            doc
                .fontSize(8)
                .fillColor('#9ca3af')
                .text(
                    `Reprint-safe voucher · Page ${i + 1} of ${pages.count} · ${payment.paymentNumber}`,
                    left,
                    doc.page.height - 36,
                    { width, align: 'center' },
                )
        }

        if (!payment.company?.name) {
            throw new BadRequestException('Company branding is incomplete for voucher print.')
        }

        doc.end()
        return done
    }
}
