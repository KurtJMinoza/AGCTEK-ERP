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
import type { UploadFicoArDocumentAttachmentDto } from './dto/fico-accounts-receivable.dto'
import { FicoCompanyAccessService } from './fico-company-access.service'
import type { AuthRequestUser } from '../auth/auth.decorator'

const storage = createDocumentStorage('fico', 'ar-document-attachments')

@Injectable()
export class FicoArDocumentAttachmentService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
    ) {}

    async list(documentId: string, companyId: string, user: AuthRequestUser | undefined) {
        await this.access.assertAccess(user, companyId)
        await this.assertDocument(documentId, companyId)
        return this.prisma.ficoArDocumentAttachment.findMany({
            where: { documentId, deletedAt: null },
            orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }],
        })
    }

    async upload(
        documentId: string,
        companyId: string,
        dto: UploadFicoArDocumentAttachmentDto,
        user: AuthRequestUser | undefined,
    ) {
        await this.access.assertAccess(user, companyId)
        const document = await this.assertDocument(documentId, companyId)
        if (document.status === 'REVERSED') {
            throw new BadRequestException(
                'Cannot attach documents to a reversed AR document.',
            )
        }
        return this.saveAttachment(documentId, dto, user?.id ?? null)
    }

    async saveAttachment(
        documentId: string,
        dto: UploadFicoArDocumentAttachmentDto,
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
            storageKey = storage.buildKey('ar-document', documentId, fileName)
        } catch (error) {
            if (error instanceof UnsupportedDocumentTypeError) {
                throw new BadRequestException(error.message)
            }
            throw error
        }
        storage.save(storageKey, buffer)
        try {
            const previous = await this.prisma.ficoArDocumentAttachment.aggregate({
                where: { documentId, fileName },
                _max: { version: true },
            })
            return this.prisma.ficoArDocumentAttachment.create({
                data: {
                    documentId,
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
        documentId: string,
        attachmentId: string,
        companyId: string,
        user: AuthRequestUser | undefined,
    ) {
        await this.access.assertAccess(user, companyId)
        await this.assertDocument(documentId, companyId)
        const row = await this.prisma.ficoArDocumentAttachment.findFirst({
            where: { id: attachmentId, documentId, deletedAt: null },
        })
        if (!row) throw new NotFoundException('Attachment not found')
        return { row, stream: storage.read(row.storageKey) }
    }

    private async assertDocument(documentId: string, companyId: string) {
        const document = await this.prisma.ficoArDocument.findFirst({
            where: { id: documentId, companyId },
            select: { id: true, status: true },
        })
        if (!document) throw new NotFoundException('AR document not found')
        return document
    }
}
