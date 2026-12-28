import {
    BadRequestException,
    Injectable,
    NotFoundException,
} from '@nestjs/common'
import type { AuthRequestUser } from '../auth/auth.decorator'
import { PrismaService } from '../prisma/prisma.service'
import {
    FicoTreasuryAccountQueryDto,
    UpsertFicoTreasuryAccountDto,
} from './dto/fico-treasury.dto'
import { FicoCompanyAccessService } from './fico-company-access.service'

type Actor = AuthRequestUser | undefined

@Injectable()
export class FicoTreasuryAccountService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly access: FicoCompanyAccessService,
    ) {}

    async listAccounts(query: FicoTreasuryAccountQueryDto, user: Actor) {
        await this.access.assertAccess(user, query.companyId)
        return this.prisma.ficoTreasuryAccount.findMany({
            where: {
                companyId: query.companyId,
                ...(query.accountKind
                    ? { accountKind: query.accountKind }
                    : {}),
                ...(query.branchId ? { branchId: query.branchId } : {}),
                ...(query.paymentMethodCode
                    ? {
                          paymentMethodCode: query.paymentMethodCode
                              .trim()
                              .toUpperCase(),
                      }
                    : {}),
            },
            include: {
                glAccount: {
                    select: {
                        id: true,
                        accountCode: true,
                        accountName: true,
                        accountType: true,
                        status: true,
                        isPostingAccount: true,
                        allowAutomaticPosting: true,
                        isReconciliationAccount: true,
                        taxCategory: true,
                        chartOfAccountsId: true,
                        accountGroup: { select: { code: true, name: true } },
                    },
                },
                branch: { select: { id: true, code: true, name: true } },
            },
            orderBy: [{ accountKind: 'asc' }, { accountCode: 'asc' }],
        })
    }

    async listMarketplaceSettlementAccounts(companyId: string, user: Actor) {
        const accounts = await this.listAccounts(
            { companyId, accountKind: 'BANK' },
            user,
        )
        return accounts.filter(
            (account) =>
                account.status === 'ACTIVE' && !account.postingBlocked,
        )
    }

    async upsertAccount(
        accountId: string | null,
        dto: UpsertFicoTreasuryAccountDto,
        user: Actor,
    ) {
        await this.access.assertAccess(user, dto.companyId)
        const currencyCode = (dto.currencyCode ?? 'PHP').trim().toUpperCase()
        const gl = await this.prisma.ficoGlAccount.findUnique({
            where: { id: dto.glAccountId },
            select: {
                id: true,
                status: true,
                isPostingAccount: true,
                accountType: true,
                allowAutomaticPosting: true,
                isReconciliationAccount: true,
                taxCategory: true,
                accountName: true,
                chartOfAccountsId: true,
                accountGroup: { select: { code: true, name: true } },
                companyAssignments: {
                    where: { companyId: dto.companyId, postingEnabled: true },
                    select: { id: true },
                },
            },
        })
        if (!gl?.isPostingAccount || gl.status !== 'ACTIVE') {
            throw new BadRequestException(
                'Treasury account must link to an active posting G/L account.',
            )
        }
        if (dto.accountKind === 'BANK') {
            const companyAccounting =
                await this.prisma.ficoCompanyAccountingSettings.findFirst({
                    where: { companyId: dto.companyId, status: 'ACTIVE' },
                    select: {
                        chartOfAccountsId: true,
                        defaultReceivableAccountId: true,
                        defaultInventoryAccountId: true,
                        defaultTaxInputAccountId: true,
                        defaultCostOfGoodsSoldAccountId: true,
                    },
                })
            const blockedByPurpose =
                !companyAccounting?.chartOfAccountsId ||
                [
                    companyAccounting.defaultReceivableAccountId,
                    companyAccounting.defaultInventoryAccountId,
                    companyAccounting.defaultTaxInputAccountId,
                    companyAccounting.defaultCostOfGoodsSoldAccountId,
                ]
                    .filter((id): id is string => Boolean(id))
                    .includes(gl.id) ||
                Boolean(gl.taxCategory) ||
                /receivable|inventory|tax|cogs|cost.of.goods|wip|write.off/i.test(
                    `${gl.accountName} ${gl.accountGroup.code} ${gl.accountGroup.name}`,
                )
            if (
                !companyAccounting?.chartOfAccountsId ||
                gl.chartOfAccountsId !== companyAccounting.chartOfAccountsId ||
                gl.accountType !== 'ASSET' ||
                !gl.allowAutomaticPosting ||
                gl.isReconciliationAccount ||
                !gl.companyAssignments.length ||
                blockedByPurpose
            ) {
                throw new BadRequestException(
                    'A bank treasury account must link to an active, company-assigned, automatically postable asset G/L account that is not reserved for receivables, inventory, tax, or cost of goods sold.',
                )
            }
        }

        const data = {
            companyId: dto.companyId,
            accountCode: dto.accountCode.trim(),
            accountName: dto.accountName.trim(),
            accountKind: dto.accountKind,
            glAccountId: dto.glAccountId,
            currencyCode,
            branchId: dto.branchId ?? null,
            paymentMethodCode:
                dto.paymentMethodCode?.trim().toUpperCase() ?? null,
            providerCode: dto.providerCode?.trim().toUpperCase() ?? null,
            bankName: dto.bankName?.trim() ?? null,
            accountNumberMask: dto.accountNumberMask?.trim() ?? null,
            status: dto.status ?? 'ACTIVE',
            postingBlocked: dto.postingBlocked === true,
            updatedBy: user?.id ?? null,
        }

        if (accountId) {
            const existing = await this.prisma.ficoTreasuryAccount.findFirst({
                where: { id: accountId, companyId: dto.companyId },
            })
            if (!existing) {
                throw new NotFoundException('Treasury account not found.')
            }
            return this.prisma.ficoTreasuryAccount.update({
                where: { id: accountId },
                data,
                include: {
                    glAccount: {
                        select: {
                            id: true,
                            accountCode: true,
                            accountName: true,
                            accountType: true,
                            status: true,
                            isPostingAccount: true,
                            allowAutomaticPosting: true,
                            isReconciliationAccount: true,
                            taxCategory: true,
                            chartOfAccountsId: true,
                            accountGroup: {
                                select: { code: true, name: true },
                            },
                        },
                    },
                },
            })
        }

        return this.prisma.ficoTreasuryAccount.create({
            data: {
                ...data,
                createdBy: user?.id ?? null,
            },
            include: {
                glAccount: {
                    select: {
                        id: true,
                        accountCode: true,
                        accountName: true,
                        accountType: true,
                        status: true,
                        isPostingAccount: true,
                        allowAutomaticPosting: true,
                        isReconciliationAccount: true,
                        taxCategory: true,
                        chartOfAccountsId: true,
                        accountGroup: { select: { code: true, name: true } },
                    },
                },
            },
        })
    }
}
