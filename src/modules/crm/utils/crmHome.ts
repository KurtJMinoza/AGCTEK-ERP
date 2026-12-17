export type CrmHomeTab = 'overview' | 'calendar'

export function isCrmHomeTab(value: string | null): value is CrmHomeTab {
    return value === 'overview' || value === 'calendar'
}

/** Query wins, then the saved tab, then the role default. Hidden tabs are skipped. */
export function resolveCrmHomeTab(input: {
    queryTab: string | null
    storedTab: string | null
    defaultTab: CrmHomeTab
    canOverview: boolean
    canCalendar: boolean
}): CrmHomeTab {
    const allowed = (tab: CrmHomeTab) =>
        (tab === 'overview' && input.canOverview) ||
        (tab === 'calendar' && input.canCalendar)

    if (isCrmHomeTab(input.queryTab) && allowed(input.queryTab)) return input.queryTab
    if (isCrmHomeTab(input.storedTab) && allowed(input.storedTab)) return input.storedTab
    if (allowed(input.defaultTab)) return input.defaultTab
    return input.canCalendar ? 'calendar' : 'overview'
}

/** `team` and `all` both mean every owner. Anything else is the signed-in user. */
export function parseCrmHomeScope(value: string | null): 'mine' | 'all' {
    return value === 'team' || value === 'all' ? 'all' : 'mine'
}
