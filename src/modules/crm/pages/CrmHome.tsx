'use client'

import { useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useRef } from 'react'
import Segment from '@/components/ui/Segment'
import Tabs from '@/components/ui/Tabs'
import PageContainer from '@/components/shared/PageContainer'
import PageHeader from '@/components/shared/PageHeader'
import ActivityCalendar from './ActivityCalendar'
import CrmOverview from './Dashboard'
import { crmDashboardBreadcrumbs } from '../utils/breadcrumbs'
import {
    parseCrmHomeScope,
    resolveCrmHomeTab,
    type CrmHomeTab,
} from '../utils/crmHome'

const { TabList, TabNav, TabContent } = Tabs
const TAB_PREF = 'crm.home.tab'

export default function CrmHome({
    canOverview,
    canCalendar,
    defaultTab,
}: {
    canOverview: boolean
    canCalendar: boolean
    defaultTab: CrmHomeTab
}) {
    const router = useRouter()
    const searchParams = useSearchParams()
    const appliedPref = useRef(false)

    const rawTab = searchParams.get('tab')
    const queryTab = rawTab === 'overview' || rawTab === 'calendar' ? rawTab : null
    const tab = resolveCrmHomeTab({
        queryTab,
        storedTab: null,
        defaultTab,
        canOverview,
        canCalendar,
    })
    const scope = parseCrmHomeScope(searchParams.get('scope'))

    useEffect(() => {
        if (appliedPref.current || queryTab) return
        appliedPref.current = true
        const stored = window.localStorage.getItem(TAB_PREF)
        if (stored !== 'overview' && stored !== 'calendar') return
        const allowed =
            (stored === 'overview' && canOverview) ||
            (stored === 'calendar' && canCalendar)
        if (!allowed || stored === tab) return
        const params = new URLSearchParams(searchParams.toString())
        params.set('tab', stored)
        router.replace(`/crm?${params.toString()}`, { scroll: false })
    }, [canCalendar, canOverview, queryTab, router, searchParams, tab])

    const writeQuery = (next: { tab?: CrmHomeTab; scope?: 'mine' | 'all' }) => {
        const params = new URLSearchParams(searchParams.toString())
        const nextTab = next.tab ?? tab
        params.set('tab', nextTab)
        if (next.tab) window.localStorage.setItem(TAB_PREF, next.tab)
        const nextScope = next.scope ?? scope
        if (nextScope === 'all') params.set('scope', 'team')
        else params.delete('scope')
        router.replace(`/crm?${params.toString()}`, { scroll: false })
    }

    return (
        <PageContainer>
            <PageHeader
                title="CRM Home"
                description="Priorities on Overview, schedule on Calendar. Mine is your work; Team is every owner."
                breadcrumbs={crmDashboardBreadcrumbs()}
                actions={
                    <Segment
                        size="sm"
                        value={scope === 'all' ? 'team' : 'mine'}
                        onChange={(value) =>
                            writeQuery({ scope: value === 'team' ? 'all' : 'mine' })
                        }
                    >
                        <Segment.Item value="mine">Mine</Segment.Item>
                        <Segment.Item value="team">Team</Segment.Item>
                    </Segment>
                }
            />

            <Tabs
                value={tab}
                onChange={(value) => {
                    if (value === 'overview' || value === 'calendar') {
                        writeQuery({ tab: value })
                    }
                }}
            >
                {canOverview && canCalendar ? (
                    <TabList className="mb-4">
                        <TabNav value="overview">Overview</TabNav>
                        <TabNav value="calendar">Calendar</TabNav>
                    </TabList>
                ) : null}
                {canOverview ? (
                    <TabContent value="overview">
                        <CrmOverview scope={scope} />
                    </TabContent>
                ) : null}
                {canCalendar ? (
                    <TabContent value="calendar">
                        <ActivityCalendar scope={scope} />
                    </TabContent>
                ) : null}
            </Tabs>
        </PageContainer>
    )
}
