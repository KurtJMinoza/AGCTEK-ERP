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
import type { UploadFicoApDocumentAttachmentDto } from './dto/fico-accounts-payable.dto'
import { FicoCompanyAccessService } from './fico-company-access.service'
import type { AuthRequestUser } from '../auth/auth.decorator'

const storage = createDocumentStorage('fico', 'ap-document-attachments')

@Injectable()
export class FicoApDocumentAttachmentService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
    ) {}

    async list(documentId: string, companyId: string, user: AuthRequestUser | undefined) {
        await this.access.assertAccess(user, companyId)
        await this.assertDocument(documentId, companyId)
        return this.prisma.ficoApDocumentAttachment.findMany({
            where: { documentId, deletedAt: null },
            orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }],
        })
    }

    async upload(
        documentId: string,
        companyId: string,
        dto: UploadFicoApDocumentAttachmentDto,
        user: AuthRequestUser | undefined,
    ) {
        await this.access.assertAccess(user, companyId)
        const document = await this.assertDocument(documentId, companyId)
        if (document.status === 'REVERSED') {
            throw new BadRequestException(
                'Cannot attach documents to a reversed AP document.',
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
            storageKey = storage.buildKey('ap-document', documentId, fileName)
        } catch (error) {
            if (error instanceof UnsupportedDocumentTypeError) {
                throw new BadRequestException(error.message)
            }
            throw error
        }
        storage.save(storageKey, buffer)
        try {
            const previous = await this.prisma.ficoApDocumentAttachment.aggregate({
                where: { documentId, fileName },
                _max: { version: true },
            })
            return this.prisma.ficoApDocumentAttachment.create({
                data: {
                    documentId,
                    documentType: dto.documentType ?? 'OTHER',
                    fileName,
                    version: (previous._max.version ?? 0) + 1,
                    storageKey,
                    mimeType: dto.mimeType ?? null,
                    fileSize: buffer.length,
                    uploadedBy: user?.id ?? null,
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
        const row = await this.prisma.ficoApDocumentAttachment.findFirst({
            where: { id: attachmentId, documentId, deletedAt: null },
        })
        if (!row) throw new NotFoundException('Attachment not found')
        const stream = storage.read(row.storageKey)
        return { row, stream }
    }

    private async assertDocument(documentId: string, companyId: string) {
        const document = await this.prisma.ficoApDocument.findFirst({
            where: { id: documentId, companyId },
            select: { id: true, status: true, documentType: true },
        })
        if (!document) throw new NotFoundException('AP document not found')
        return document
    }
}
