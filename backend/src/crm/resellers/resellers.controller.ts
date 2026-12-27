import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common'
import { CurrentUser, type AuthRequestUser } from '../../auth/auth.decorator'
import { RequirePermission } from '../../permissions/permission.guard'
import {
    CreateResellerRegistrationDto,
    ListResellersQueryDto,
    ListTiersQueryDto,
    LookupResellerQueryDto,
    ChangeResellerStatusDto,
    RejectResellerDto,
    RequestResellerUpgradeDto,
    ResellerUpgradeReasonDto,
    UpdateResellerRegistrationDto,
} from './dto/reseller.dto'
import { CrmResellersService } from './resellers.service'
import { CrmResellerProgramService } from './reseller-program.service'
import { CrmResellerRebateService } from './reseller-rebate.service'
import { CrmResellerUpgradesService } from './reseller-upgrades.service'
import { FicoCompanyAccessService } from '../../fico/fico-company-access.service'

@Controller('crm/resellers')
export class CrmResellersController {
    constructor(
        private readonly resellers: CrmResellersService,
        private readonly program: CrmResellerProgramService,
        private readonly rebateLedger: CrmResellerRebateService,
        private readonly access: FicoCompanyAccessService,
        private readonly upgrades: CrmResellerUpgradesService,
    ) {}

    @Get('companies')
    @RequirePermission('crm.resellers', 'read')
    companies(@CurrentUser() user: AuthRequestUser) {
        return this.access.listAccessibleCompanies(user)
    }

    @Get('lookup')
    @RequirePermission('crm.resellers', 'read')
    lookup(@Query() query: LookupResellerQueryDto, @CurrentUser() user: AuthRequestUser) {
        return this.resellers.lookup(query.companyId, query.code, user)
    }

    /** Current package tiers for the registration form. Settings changes stay on reseller-settings. */
    @Get('tiers')
    @RequirePermission('crm.resellers', 'read')
    tiers(@Query() query: ListTiersQueryDto, @CurrentUser() user: AuthRequestUser) {
        return this.program.listTiers(query.companyId, user)
    }

    @Get('program')
    @RequirePermission('crm.resellers', 'read')
    programSettings(@Query('companyId') companyId: string, @CurrentUser() user: AuthRequestUser) {
        return this.program.getSettings(companyId, user)
    }

    @Get()
    @RequirePermission('crm.resellers', 'read')
    list(@Query() query: ListResellersQueryDto, @CurrentUser() user: AuthRequestUser) {
        return this.resellers.list(query, user)
    }

    @Get(':id')
    @RequirePermission('crm.resellers', 'read')
    findOne(@Param('id') id: string, @CurrentUser() user: AuthRequestUser) {
        return this.resellers.findOne(id, user)
    }

    @Get(':id/history')
    @RequirePermission('crm.resellers', 'read')
    history(@Param('id') id: string, @CurrentUser() user: AuthRequestUser) {
        return this.resellers.history(id, user)
    }

    @Get(':id/rebates')
    @RequirePermission('crm.resellers', 'read')
    listRebates(@Param('id') id: string, @CurrentUser() user: AuthRequestUser) {
        return this.rebateLedger.listForRegistration(id, user)
    }

    @Post()
    @RequirePermission('crm.resellers', 'create')
    create(@Body() dto: CreateResellerRegistrationDto, @CurrentUser() user: AuthRequestUser) {
        return this.resellers.create(dto, user)
    }

    @Patch(':id')
    @RequirePermission('crm.resellers', 'update')
    update(
        @Param('id') id: string,
        @Body() dto: UpdateResellerRegistrationDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.resellers.update(id, dto, user)
    }

    @Post(':id/verify-payment')
    @RequirePermission('crm.reseller-payment-verification', 'update')
    verifyPayment(@Param('id') id: string, @CurrentUser() user: AuthRequestUser) {
        return this.resellers.verifyPayment(id, user)
    }

    @Post(':id/approve')
    @RequirePermission('crm.reseller-approvals', 'update')
    approve(@Param('id') id: string, @CurrentUser() user: AuthRequestUser) {
        return this.resellers.approve(id, user)
    }

    @Post(':id/reject')
    @RequirePermission('crm.reseller-approvals', 'update')
    reject(
        @Param('id') id: string,
        @Body() dto: RejectResellerDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.resellers.reject(id, dto.reason, user)
    }

    @Post(':id/suspend')
    @RequirePermission('crm.reseller-status', 'update')
    suspend(
        @Param('id') id: string,
        @Body() dto: ChangeResellerStatusDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.resellers.changeStatus(id, 'SUSPENDED', dto.reason, user)
    }

    @Post(':id/reactivate')
    @RequirePermission('crm.reseller-status', 'update')
    reactivate(
        @Param('id') id: string,
        @Body() dto: ChangeResellerStatusDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.resellers.changeStatus(id, 'ACTIVE', dto.reason, user)
    }

    @Post(':id/terminate')
    @RequirePermission('crm.reseller-status', 'update')
    terminate(
        @Param('id') id: string,
        @Body() dto: ChangeResellerStatusDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.resellers.changeStatus(id, 'TERMINATED', dto.reason, user)
    }

    @Post(':id/package-order')
    @RequirePermission('crm.reseller-approvals', 'update')
    createPackageOrder(@Param('id') id: string, @CurrentUser() user: AuthRequestUser) {
        return this.resellers.createPackageOrder(id, user)
    }

    @Get(':id/upgrades')
    @RequirePermission('crm.resellers', 'read')
    listUpgrades(@Param('id') id: string, @CurrentUser() user: AuthRequestUser) {
        return this.upgrades.list(id, user)
    }

    @Post(':id/upgrades')
    @RequirePermission('crm.resellers', 'create')
    requestUpgrade(
        @Param('id') id: string,
        @Body() dto: RequestResellerUpgradeDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.upgrades.request(id, dto, user)
    }

    @Post(':id/upgrades/:upgradeId/verify-payment')
    @RequirePermission('crm.reseller-payment-verification', 'update')
    verifyUpgradePayment(
        @Param('id') id: string,
        @Param('upgradeId') upgradeId: string,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.upgrades.verifyPayment(id, upgradeId, user)
    }

    @Post(':id/upgrades/:upgradeId/approve')
    @RequirePermission('crm.reseller-approvals', 'update')
    approveUpgrade(
        @Param('id') id: string,
        @Param('upgradeId') upgradeId: string,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.upgrades.approve(id, upgradeId, user)
    }

    @Post(':id/upgrades/:upgradeId/reject')
    @RequirePermission('crm.reseller-approvals', 'update')
    rejectUpgrade(
        @Param('id') id: string,
        @Param('upgradeId') upgradeId: string,
        @Body() dto: ResellerUpgradeReasonDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.upgrades.reject(id, upgradeId, dto.reason, user)
    }

    @Post(':id/upgrades/:upgradeId/cancel')
    @RequirePermission('crm.resellers', 'update')
    cancelUpgrade(
        @Param('id') id: string,
        @Param('upgradeId') upgradeId: string,
        @Body() dto: ResellerUpgradeReasonDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.upgrades.cancel(id, upgradeId, dto.reason, user)
    }

    @Post(':id/upgrades/:upgradeId/order')
    @RequirePermission('crm.reseller-approvals', 'update')
    createUpgradeOrder(
        @Param('id') id: string,
        @Param('upgradeId') upgradeId: string,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.upgrades.createOrder(id, upgradeId, user)
    }
}
