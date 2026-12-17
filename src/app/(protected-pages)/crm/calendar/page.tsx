import { redirect } from 'next/navigation'

/** Activity calendar now lives on CRM Home. */
export default function CrmCalendarRedirect() {
    redirect('/crm?tab=calendar')
}
