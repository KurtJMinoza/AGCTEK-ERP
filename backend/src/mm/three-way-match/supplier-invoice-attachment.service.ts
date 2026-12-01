import {
    BadRequestException,
    Injectable,
    NotFoundException,
    PayloadTooLargeException,
} from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import {
    createDocumentStorage,
    DOCUMENT_MAX_BYTES,
    sanitizeDocumentFileName,
    UnsupportedDocumentTypeError,
} from '../../common/document-storage'
import type { UploadSupplierInvoiceAttachmentDto } from './dto/three-way-match.dto'

const storage = createDocumentStorage('mm', 'supplier-invoice-attachments')

@Injectable()
export class SupplierInvoiceAttachmentService {
    constructor(private readonly prisma: PrismaService) {}

    async list(invoiceId: string) {
        await this.assertInvoice(invoiceId)
        return this.prisma.mmSupplierInvoiceAttachment.findMany({
            where: { invoiceId, deletedAt: null },
            orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }],
        })
    }

    async upload(
        invoiceId: string,
        dto: UploadSupplierInvoiceAttachmentDto,
        userId?: string,
    ) {
        const invoice = await this.assertInvoice(invoiceId)
        if (['CANCELLED', 'REVERSED'].includes(invoice.lifecycleStatus)) {
            throw new BadRequestException(
                'Cannot attach documents to a cancelled or reversed invoice.',
            )
        }
        const buffer = Buffer.from(dto.contentBase64, 'base64')
        if (buffer.length === 0) throw new BadRequestException('The file is empty')
        if (buffer.length > DOCUMENT_MAX_BYTES) {
            throw new PayloadTooLargeException('Attachments are limited to 10 MB')
        }
        const fileName = sanitizeDocumentFileName(dto.fileName)
        let storageKey: string
        try {
            storageKey = storage.buildKey('invoice', invoiceId, fileName)
        } catch (error) {
            if (error instanceof UnsupportedDocumentTypeError) {
                throw new BadRequestException(error.message)
            }
            throw error
        }
        storage.save(storageKey, buffer)
        try {
            const previous = await this.prisma.mmSupplierInvoiceAttachment.aggregate({
                where: { invoiceId, fileName },
                _max: { version: true },
            })
            return this.prisma.mmSupplierInvoiceAttachment.create({
                data: {
                    invoiceId,
                    documentType: dto.documentType ?? 'OTHER',
                    fileName,
                    version: (previous._max.version ?? 0) + 1,
                    storageKey,
                    mimeType: dto.mimeType ?? null,
                    fileSize: buffer.length,
                    uploadedBy: userId ?? null,
                },
            })
        } catch (error) {
            storage.remove(storageKey)
            throw error
        }
    }

    async download(invoiceId: string, attachmentId: string) {
        await this.assertInvoice(invoiceId)
        const row = await this.prisma.mmSupplierInvoiceAttachment.findFirst({
            where: { id: attachmentId, invoiceId, deletedAt: null },
        })
        if (!row) throw new NotFoundException('Attachment not found')
        const stream = storage.read(row.storageKey)
        return { row, stream }
    }

    async remove(invoiceId: string, attachmentId: string) {
        await this.assertInvoice(invoiceId)
        const row = await this.prisma.mmSupplierInvoiceAttachment.findFirst({
            where: { id: attachmentId, invoiceId, deletedAt: null },
        })
        if (!row) throw new NotFoundException('Attachment not found')
        await this.prisma.mmSupplierInvoiceAttachment.update({
            where: { id: attachmentId },
            data: { deletedAt: new Date() },
        })
        return { id: attachmentId, removed: true }
    }

    private async assertInvoice(invoiceId: string) {
        const invoice = await this.prisma.mmSupplierInvoice.findUnique({
            where: { id: invoiceId },
            select: { id: true, lifecycleStatus: true },
        })
        if (!invoice) throw new NotFoundException('Supplier invoice not found')
        return invoice
    }
}
