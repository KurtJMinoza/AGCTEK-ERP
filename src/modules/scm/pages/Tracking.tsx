'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import Alert from '@/components/ui/Alert'
import ScrollBar from '@/components/ui/ScrollBar'
import AdaptiveCard from '@/components/shared/AdaptiveCard'
import PageContainer from '@/components/shared/PageContainer'
import PageHeader from '@/components/shared/PageHeader'
import StatusBadge from '@/components/shared/StatusBadge'
import FleetMapPanel from '../components/tracking/FleetMapPanel'
import GeofenceEditPanel from '../components/tracking/GeofenceEditPanel'
import TrackingFleetList from '../components/tracking/TrackingFleetList'
import TrackingStatsBar from '../components/tracking/TrackingStatsBar'
import TrackingStatusChips from '../components/tracking/TrackingStatusChips'
import TrackingUnitCallout from '../components/tracking/TrackingUnitCallout'
import { useFleetTracking } from '../hooks/useFleetTracking'
import { useFocusedVehicleTrail } from '../hooks/useFocusedVehicleTrail'
import { useGeofences } from '../hooks/useGeofences'
import useResourceAccess from '@/utils/hooks/useResourceAccess'
import { scmPageBreadcrumbs } from '../utils/breadcrumbs'
import { computeTrackingMetrics } from '../utils/trackingMetrics'
import type { GeofenceZone } from '../utils/geofences'
import type { GeofenceDraft } from '../components/tracking/GeofenceDrawLayer'
import { formatStatusLabel } from '../utils/status'
import classNames from '@/utils/classNames'

type Option = { value: string; label: string }

const statusOptions: Option[] = [
    { value: '', label: 'All statuses' },
    { value: 'AVAILABLE', label: 'Available' },
    { value: 'IN_TRANSIT', label: 'In Transit' },
    { value: 'MAINTENANCE', label: 'Maintenance' },
    { value: 'OUT_OF_SERVICE', label: 'Out of Service' },
    { value: 'INACTIVE', label: 'Inactive' },
]

const purposeOptions: Option[] = [
    { value: '', label: 'All purposes' },
    { value: 'OCULAR', label: 'Ocular only' },
    { value: 'DELIVERY', label: 'Delivery only' },
]

/**
 * GPS Fleet Map + Tile38 geofencing (SCM telematics / last-mile visibility).
 */
export default function TrackingPage() {
    const monitorRef = useRef<HTMLDivElement>(null)
    const [monitorMode, setMonitorMode] = useState(false)
    const [showDetails, setShowDetails] = useState(true)
    const [monitorError, setMonitorError] = useState<string | null>(null)
    useEffect(() => {
        const onFullscreenChange = () =>
            setMonitorMode(document.fullscreenElement === monitorRef.current)
        document.addEventListener('fullscreenchange', onFullscreenChange)
        return () =>
            document.removeEventListener('fullscreenchange', onFullscreenChange)
    }, [])

    const toggleMonitor = async () => {
        setMonitorError(null)
        try {
            if (document.fullscreenElement === monitorRef.current) {
                await document.exitFullscreen()
            } else {
                await monitorRef.current?.requestFullscreen()
            }
        } catch {
            setMonitorError(
                'Full screen is unavailable in this browser. Use the expand control on the browser panel instead.',
            )
        }
    }

    const searchParams = useSearchParams()
    const initialPurpose = searchParams.get('purpose') ?? ''
    const initialTripId = searchParams.get('tripId') ?? ''
    const initialVehicleId = searchParams.get('vehicleId')

    const {
        items,
        selected,
        selectedVehicleId,
        setSelectedVehicleId,
        toggleSelectVehicle,
        filters,
        setFilters,
        loading,
        error,
        reload,
        liveStatus,
        liveTransport,
        liveTrail,
    } = useFleetTracking({
        purpose: initialPurpose || undefined,
        tripId: initialTripId || undefined,
    })

    // Deep-link from CRM Track: prefer vehicleId query when present.
    useEffect(() => {
        if (initialVehicleId) setSelectedVehicleId(initialVehicleId)
    }, [initialVehicleId, setSelectedVehicleId])

    const geofences = useGeofences()
    const { canCreate, canUpdate, canDelete } = useResourceAccess()
    const { history } = useFocusedVehicleTrail(selectedVehicleId, liveTrail)
    const [centerRequest, setCenterRequest] = useState(0)
    const [drawing, setDrawing] = useState(false)
    const [editing, setEditing] = useState<GeofenceZone | null>(null)
    const [focusGeofenceId, setFocusGeofenceId] = useState<string | null>(null)
    const [draftGeofence, setDraftGeofence] = useState<GeofenceDraft | null>(
        null,
    )

    const metrics = useMemo(
        () => computeTrackingMetrics(selected, history),
        [selected, history],
    )

    const withGpsCount = items.filter((item) => item.latest).length

    const exitDrawMode = () => {
        setDrawing(false)
        setEditing(null)
        setDraftGeofence(null)
    }

    const startAdd = () => {
        setEditing(null)
        setDraftGeofence(null)
        setDrawing(true)
    }

    const startEdit = (zone: GeofenceZone) => {
        setEditing(zone)
        setDraftGeofence({
            lat: zone.lat,
            lng: zone.lng,
            radiusM: zone.radiusM,
            color: zone.color ?? '#38bdf8',
        })
        setDrawing(true)
    }

    return (
        <PageContainer
            ref={monitorRef}
            className={classNames(
                'min-w-0 bg-white dark:bg-gray-900',
                monitorMode && 'h-dvh overflow-y-auto p-4',
            )}
        >
            <PageHeader
                title="Live Tracking"
                description={
                    monitorMode
                        ? undefined
                        : 'Live GPS via Socket.IO — pins update as flespi pings arrive; select a unit for trail and trip context.'
                }
                breadcrumbs={
                    monitorMode ? undefined : scmPageBreadcrumbs('Tracking')
                }
                actions={
                    <div className="flex flex-wrap gap-2">
                        <Button
                            size="sm"
                            onClick={() => setShowDetails((value) => !value)}
                            aria-pressed={showDetails}
                            disabled={drawing}
                        >
                            {showDetails ? 'Hide details' : 'Show details'}
                        </Button>
                        <Button size="sm" onClick={() => void toggleMonitor()}>
                            {monitorMode
                                ? 'Exit full screen'
                                : 'Full screen monitor'}
                        </Button>
                        {canCreate && (
                            <Button
                                size="sm"
                                variant={
                                    drawing && !editing ? 'solid' : undefined
                                }
                                onClick={startAdd}
                            >
                                Add hub / geofence
                            </Button>
                        )}
                        <Button
                            size="sm"
                            loading={loading}
                            onClick={() => void reload()}
                        >
                            Refresh
                        </Button>
                    </div>
                }
            />

            {monitorError && (
                <Alert type="warning" className="mb-4">
                    {monitorError}
                </Alert>
            )}

            {error ? (
                <Alert
                    showIcon
                    type="danger"
                    className="mb-4"
                    title="API error"
                >
                    {error}
                </Alert>
            ) : null}

            {geofences.error ? (
                <Alert
                    showIcon
                    type="warning"
                    className="mb-4"
                    title="Geofences"
                >
                    {geofences.error}
                </Alert>
            ) : null}

            <AdaptiveCard className="relative z-20 mb-4">
                <div className="flex flex-wrap items-center gap-3">
                    <Input
                        className="w-full sm:w-64 sm:shrink-0"
                        placeholder="Search plate, code, make…"
                        value={filters.search ?? ''}
                        onChange={(e) =>
                            setFilters((current) => ({
                                ...current,
                                search: e.target.value,
                            }))
                        }
                    />
                    <Select
                        className="w-full sm:w-44 sm:shrink-0"
                        options={statusOptions}
                        menuPosition="fixed"
                        styles={{
                            menuPortal: (base) => ({ ...base, zIndex: 60 }),
                            menu: (base) => ({ ...base, zIndex: 60 }),
                        }}
                        value={
                            statusOptions.find(
                                (option) =>
                                    option.value === (filters.status ?? ''),
                            ) ?? statusOptions[0]
                        }
                        onChange={(option) =>
                            setFilters((current) => ({
                                ...current,
                                status: (option?.value ??
                                    '') as typeof current.status,
                            }))
                        }
                    />
                    <Select
                        className="w-full sm:w-44 sm:shrink-0"
                        options={purposeOptions}
                        menuPosition="fixed"
                        styles={{
                            menuPortal: (base) => ({ ...base, zIndex: 60 }),
                            menu: (base) => ({ ...base, zIndex: 60 }),
                        }}
                        value={
                            purposeOptions.find(
                                (option) =>
                                    option.value === (filters.purpose ?? ''),
                            ) ?? purposeOptions[0]
                        }
                        onChange={(option) =>
                            setFilters((current) => ({
                                ...current,
                                purpose: option?.value || undefined,
                                tripId: undefined,
                            }))
                        }
                    />
                    {filters.purpose === 'OCULAR' || filters.tripId ? (
                        <StatusBadge tone="info">
                            {filters.tripId ? 'Trip-scoped' : 'Ocular filter'}
                        </StatusBadge>
                    ) : null}
                    <div className="lg:ml-auto">
                        <TrackingStatusChips
                            plateNumber={selected?.vehicle.plateNumber}
                            fixQuality={metrics.gpsFixQuality}
                            speedKmh={metrics.currentSpeedKmh}
                            liveStatus={liveStatus}
                            liveTransport={liveTransport}
                        />
                    </div>
                    <p className="shrink-0 text-sm text-gray-500 dark:text-gray-400">
                        {withGpsCount}/{items.length} with GPS ·{' '}
                        {geofences.data.length} geofences
                    </p>
                </div>
            </AdaptiveCard>

            <AdaptiveCard
                className="min-w-0 h-[max(480px,calc(100dvh-300px))]"
                bodyClass="h-full min-h-0 p-2"
            >
                <FleetMapPanel
                    items={items}
                    selectedVehicleId={selectedVehicleId}
                    onSelect={(id) => setSelectedVehicleId(id)}
                    history={history}
                    geofences={
                        drawing && editing
                            ? geofences.data.filter((z) => z.id !== editing.id)
                            : geofences.data
                    }
                    centerRequest={centerRequest}
                    focusGeofenceId={focusGeofenceId}
                    drawGeofenceEnabled={drawing}
                    draftGeofence={draftGeofence}
                    onDraftGeofenceChange={setDraftGeofence}
                />
            </AdaptiveCard>

            <div className="my-4">
                <TrackingStatsBar metrics={metrics} />
            </div>

            <div
                className={classNames(
                    'relative z-0 grid grid-cols-1 gap-4',
                    showDetails || drawing ? 'lg:grid-cols-2' : 'grid-cols-1',
                )}
            >
                <AdaptiveCard
                    className="min-w-0 h-[480px]"
                    bodyClass="flex h-full min-h-0 flex-col overflow-hidden p-0"
                >
                    <TrackingFleetList
                        items={items}
                        selectedVehicleId={selectedVehicleId}
                        loading={loading}
                        onSelect={toggleSelectVehicle}
                    />
                    <div className="shrink-0 border-t border-gray-200 dark:border-gray-700">
                        <div className="px-4 py-2">
                            <h6 className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                                Hubs / geofences
                            </h6>
                        </div>
                        <ScrollBar className="max-h-48">
                            <ul className="divide-y divide-gray-200 dark:divide-gray-700">
                                {geofences.data.map((zone) => (
                                    <li
                                        key={zone.id}
                                        className="flex cursor-pointer items-center justify-between gap-2 px-4 py-2 hover:bg-gray-50 dark:hover:bg-gray-800/60"
                                        onClick={() =>
                                            setFocusGeofenceId(
                                                `${zone.id}:${Date.now()}`,
                                            )
                                        }
                                    >
                                        <div className="min-w-0">
                                            <p className="truncate text-sm font-medium">
                                                {zone.name}
                                            </p>
                                            <p className="text-xs text-gray-500">
                                                {zone.code} ·{' '}
                                                {formatStatusLabel(zone.kind)} ·{' '}
                                                {zone.radiusM} m
                                            </p>
                                        </div>
                                        <div
                                            className="flex shrink-0 gap-1"
                                            onClick={(e) => e.stopPropagation()}
                                        >
                                            {canUpdate && (
                                                <Button
                                                    size="xs"
                                                    onClick={() =>
                                                        startEdit(zone)
                                                    }
                                                >
                                                    Edit
                                                </Button>
                                            )}
                                            {canDelete && (
                                                <Button
                                                    size="xs"
                                                    variant="plain"
                                                    className="text-red-600"
                                                    onClick={() =>
                                                        void geofences.remove(
                                                            zone.id,
                                                        )
                                                    }
                                                >
                                                    Del
                                                </Button>
                                            )}
                                        </div>
                                    </li>
                                ))}
                                {geofences.data.length === 0 &&
                                !geofences.loading ? (
                                    <li className="px-4 py-6 text-center text-xs text-gray-500">
                                        No geofences yet — add a hub on the map.
                                    </li>
                                ) : null}
                            </ul>
                        </ScrollBar>
                    </div>
                </AdaptiveCard>

                {(showDetails || drawing) && (
                    <AdaptiveCard
                        className="min-w-0 h-[480px]"
                        bodyClass="flex h-full flex-col overflow-y-auto"
                    >
                        {drawing ? (
                            <GeofenceEditPanel
                                initial={editing}
                                draft={draftGeofence}
                                onDraftChange={setDraftGeofence}
                                onCancel={exitDrawMode}
                                onSave={async (body) => {
                                    if (editing) {
                                        await geofences.update(editing.id, body)
                                        setFocusGeofenceId(
                                            `${editing.id}:${Date.now()}`,
                                        )
                                    } else {
                                        const created =
                                            await geofences.create(body)
                                        setFocusGeofenceId(
                                            `${created.id}:${Date.now()}`,
                                        )
                                    }
                                    exitDrawMode()
                                }}
                            />
                        ) : (
                            <>
                                <TrackingUnitCallout
                                    item={selected}
                                    onClear={() => setSelectedVehicleId(null)}
                                    onCenter={() => {
                                        if (selectedVehicleId) {
                                            setCenterRequest((n) => n + 1)
                                        }
                                    }}
                                />
                                <div className="mt-4 border-t border-gray-200 pt-3 dark:border-gray-700">
                                    <StatusBadge tone="info">
                                        Tile38
                                    </StatusBadge>
                                    <p className="mt-2 text-xs text-gray-500">
                                        GPS ingest updates fleet points in
                                        Tile38. Active hubs register NEARBY
                                        FENCE hooks for enter/exit.
                                    </p>
                                </div>
                            </>
                        )}
                    </AdaptiveCard>
                )}
            </div>
        </PageContainer>
    )
}
