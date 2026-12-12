import {
    BadRequestException,
    Injectable,
    NotFoundException,
    PayloadTooLargeException,
} from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import {
    createDocumentStorage,
    DOCUMENT_MAX_BYTES,
    sanitizeDocumentFileName,
    UnsupportedDocumentTypeError,
} from '../common/document-storage'
import type { UploadFicoArPaymentAttachmentDto } from './dto/fico-accounts-receivable.dto'
import { FicoCompanyAccessService } from './fico-company-access.service'
import type { AuthRequestUser } from '../auth/auth.decorator'

const storage = createDocumentStorage('fico', 'ar-payment-attachments')

@Injectable()
export class FicoArPaymentAttachmentService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
    ) {}

    async list(paymentId: string, companyId: string, user: AuthRequestUser | undefined) {
        await this.access.assertAccess(user, companyId)
        await this.assertPayment(paymentId, companyId)
        return this.prisma.ficoArPaymentAttachment.findMany({
            where: { paymentId, deletedAt: null },
            orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }],
        })
    }

    async upload(
        paymentId: string,
        companyId: string,
        dto: UploadFicoArPaymentAttachmentDto,
        user: AuthRequestUser | undefined,
    ) {
        await this.access.assertAccess(user, companyId)
        const payment = await this.assertPayment(paymentId, companyId)
        if (payment.status === 'REVERSED') {
            throw new BadRequestException(
                'Cannot attach documents to a reversed AR collection.',
            )
        }
        return this.saveAttachment(paymentId, dto, user?.id ?? null)
    }

    async saveAttachment(
        paymentId: string,
        dto: UploadFicoArPaymentAttachmentDto,
        uploadedBy: string | null,
    ) {
        const buffer = Buffer.from(dto.contentBase64, 'base64')
        if (buffer.length === 0) throw new BadRequestException('The file is empty')
        if (buffer.length > DOCUMENT_MAX_BYTES) {
            throw new PayloadTooLargeException('Attachments are limited to 10 MB')
        }
        const fileName = sanitizeDocumentFileName(dto.fileName)
        let storageKey: string
        try {
            storageKey = storage.buildKey('ar-payment', paymentId, fileName)
        } catch (error) {
            if (error instanceof UnsupportedDocumentTypeError) {
                throw new BadRequestException(error.message)
            }
            throw error
        }
        storage.save(storageKey, buffer)
        try {
            const previous = await this.prisma.ficoArPaymentAttachment.aggregate({
                where: { paymentId, fileName },
                _max: { version: true },
            })
            return this.prisma.ficoArPaymentAttachment.create({
                data: {
                    paymentId,
                    documentType: dto.documentType ?? 'OTHER',
                    fileName,
                    version: (previous._max.version ?? 0) + 1,
                    storageKey,
                    mimeType: dto.mimeType ?? null,
                    fileSize: buffer.length,
                    uploadedBy,
                },
            })
        } catch (error) {
            storage.remove(storageKey)
            throw error
        }
    }

    async download(
        paymentId: string,
        attachmentId: string,
        companyId: string,
        user: AuthRequestUser | undefined,
    ) {
        await this.access.assertAccess(user, companyId)
        await this.assertPayment(paymentId, companyId)
        const row = await this.prisma.ficoArPaymentAttachment.findFirst({
            where: { id: attachmentId, paymentId, deletedAt: null },
        })
        if (!row) throw new NotFoundException('Attachment not found')
        const stream = storage.read(row.storageKey)
        return { row, stream }
    }

    private async assertPayment(paymentId: string, companyId: string) {
        const payment = await this.prisma.ficoArPayment.findFirst({
            where: { id: paymentId, companyId },
            select: { id: true, status: true },
        })
        if (!payment) throw new NotFoundException('AR collection not found')
        return payment
    }
}
