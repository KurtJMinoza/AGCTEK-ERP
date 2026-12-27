import { Module } from '@nestjs/common'
import { ScmModule } from '../scm/scm.module'
import { SdModule } from '../sd/sd.module'
import { CrmLeadsController } from './leads/leads.controller'
import { CrmLeadsService } from './leads/leads.service'
import { CrmOpportunitiesController } from './opportunities/opportunities.controller'
import { CrmOpportunitiesService } from './opportunities/opportunities.service'
import { CrmOpportunityHandoffService } from './opportunities/opportunity-handoff.service'
import { CrmOpportunityQuotationsService } from './opportunities/opportunity-quotations.service'
import { CrmTicketsController } from './tickets/tickets.controller'
import { CrmTicketsService } from './tickets/tickets.service'
import { CrmReturnCasesService } from './tickets/return-cases.service'
import { CrmReturnCaseListener } from './tickets/return-case.listener'
import { CrmLoyaltyController } from './loyalty/loyalty.controller'
import { CrmLoyaltyService } from './loyalty/loyalty.service'
import { CrmLoyaltyEarnListener } from './loyalty/loyalty-earn.listener'
import { CrmCustomer360Controller } from './customer-360/customer-360.controller'
import { CrmCustomer360Service } from './customer-360/customer-360.service'
import { CrmCustomerRatingsController } from './customer-ratings/customer-ratings.controller'
import { CrmCustomerRatingsService } from './customer-ratings/customer-ratings.service'
import {
    CrmActivitiesController,
    CrmCalendarActivitiesController,
    CrmLeadActivitiesController,
    CrmTicketActivitiesController,
} from './activities/activities.controller'
import { CrmActivitiesService } from './activities/activities.service'
import { CrmDashboardController } from './dashboard/dashboard.controller'
import { CrmDashboardService } from './dashboard/dashboard.service'
import { CrmMessagesController } from './messages/messages.controller'
import { CrmMessagesService } from './messages/crm-messages.service'
import { CrmUsersController } from './users/crm-users.controller'
import {
    CrmOpportunityAttachmentsController,
    CrmTicketAttachmentsController,
} from './attachments/attachments.controller'
import { CrmAttachmentsService } from './attachments/attachments.service'
import { CrmUsersService } from './users/crm-users.service'
import { CrmEmailController } from './emails/crm-email.controller'
import { CrmEmailService } from './emails/crm-email.service'
import { CrmMaildevClient } from './emails/crm-maildev.client'
import { CrmEmailInboundService } from './emails/crm-email-inbound.service'
import { CrmEmailInboundPoller } from './emails/crm-email-inbound.poller'
import { FicoCompanyAccessService } from '../fico/fico-company-access.service'
import { CrmResellersController } from './resellers/resellers.controller'
import { CrmResellersService } from './resellers/resellers.service'
import {
    CrmResellerSettingsController,
    CrmResellerTiersController,
} from './resellers/reseller-program.controller'
import { CrmResellerProgramService } from './resellers/reseller-program.service'
import { CrmResellerReferralsController } from './resellers/reseller-referrals.controller'
import { CrmResellerReferralsService } from './resellers/reseller-referrals.service'
import { CrmResellerRebateService } from './resellers/reseller-rebate.service'
import { CrmResellerRebateListener } from './resellers/reseller-rebate.listener'
import { CrmResellerRebatePoller } from './resellers/reseller-rebate.poller'
import { CrmResellerPackageOrdersService } from './resellers/reseller-package-orders.service'
import { CrmResellerMembershipService } from './resellers/reseller-membership.service'
import { CrmResellerMembershipPoller } from './resellers/reseller-membership.poller'
import { CrmResellerUpgradesService } from './resellers/reseller-upgrades.service'
import { CrmResellerAttachmentsController } from './attachments/attachments.controller'

/**
 * CRM extends SdCustomer (SD-owned customer master). Every endpoint is guarded with
 * `@RequirePermission('crm.<resource>', action)`; PermissionsModule is global.
 * SdModule supplies CustomerService (lead conversion), SalesOrderService (Closed Won
 * handoff), QuotationService (opportunity quotations) and ReturnRequestService (return cases:
 * storefront returns open a ticket; agents approve replacements through SD) so CRM creates and
 * changes SD documents only through SD. Customer 360 reads SD orders and
 * SCM shipments live through those modules' services (ScmModule exports ShipmentsService).
 */
@Module({
    imports: [SdModule, ScmModule],
    controllers: [
        CrmLeadsController,
        CrmOpportunitiesController,
        CrmTicketsController,
        CrmLoyaltyController,
        CrmCustomer360Controller,
        CrmCustomerRatingsController,
        CrmCalendarActivitiesController,
        CrmActivitiesController,
        CrmTicketActivitiesController,
        CrmDashboardController,
        CrmMessagesController,
        CrmUsersController,
        CrmLeadActivitiesController,
        CrmTicketAttachmentsController,
        CrmOpportunityAttachmentsController,
        CrmResellerAttachmentsController,
        CrmEmailController,
        CrmResellersController,
        CrmResellerSettingsController,
        CrmResellerTiersController,
        CrmResellerReferralsController,
    ],
    providers: [
        CrmLeadsService,
        CrmOpportunitiesService,
        CrmOpportunityHandoffService,
        CrmOpportunityQuotationsService,
        CrmTicketsService,
        CrmReturnCasesService,
        CrmReturnCaseListener,
        CrmLoyaltyService,
        CrmLoyaltyEarnListener,
        CrmCustomer360Service,
        CrmCustomerRatingsService,
        CrmActivitiesService,
        CrmDashboardService,
        CrmMessagesService,
        CrmUsersService,
        CrmAttachmentsService,
        CrmEmailService,
        CrmMaildevClient,
        CrmEmailInboundService,
        CrmEmailInboundPoller,
        FicoCompanyAccessService,
        CrmResellersService,
        CrmResellerProgramService,
        CrmResellerReferralsService,
        CrmResellerRebateService,
        CrmResellerRebateListener,
        CrmResellerRebatePoller,
        CrmResellerPackageOrdersService,
        CrmResellerMembershipService,
        CrmResellerMembershipPoller,
        CrmResellerUpgradesService,
    ],
})
export class CrmModule {}
