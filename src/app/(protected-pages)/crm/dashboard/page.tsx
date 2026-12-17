import { redirect } from 'next/navigation'

/** Former dashboard URL now opens CRM Home on Overview. */
export default function CrmDashboardRedirect() {
    redirect('/crm?tab=overview')
}
