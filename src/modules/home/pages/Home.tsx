'use client'

import PageContainer from '@/components/shared/PageContainer'
import PageHeader from '@/components/shared/PageHeader'
import CompanyLogo from '@/components/shared/CompanyLogo'

const Home = () => {
    return (
        <PageContainer>
            <PageHeader
                title="Home"
                description="Welcome to AGCTEK ERP"
                icon={<CompanyLogo className="h-9 w-9" />}
            />
        </PageContainer>
    )
}

export default Home
