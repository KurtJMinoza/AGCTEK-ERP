import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { CrmResellerRebateService } from './reseller-rebate.service'

const INTERVAL_MS = 60_000

/** Promotes held rebates to payable. Same interval style as the CRM inbox poller. */
@Injectable()
export class CrmResellerRebatePoller implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(CrmResellerRebatePoller.name)
    private timer: ReturnType<typeof setInterval> | null = null

    constructor(private readonly rebates: CrmResellerRebateService) {}

    onModuleInit() {
        void this.tick()
        this.timer = setInterval(() => {
            void this.tick()
        }, INTERVAL_MS)
        if (typeof this.timer.unref === 'function') this.timer.unref()
    }

    private async tick() {
        try {
            await this.rebates.releaseDue()
        } catch (error) {
            this.logger.error(
                `Reseller rebate release failed: ${error instanceof Error ? error.message : String(error)}`,
            )
        }
    }

    onModuleDestroy() {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
    }
}
