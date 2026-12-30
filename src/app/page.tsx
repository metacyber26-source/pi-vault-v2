import Script from 'next/script';
import { VaultDashboard } from '@/components/VaultDashboard';

export default function HomePage() {
  return (
    <>
      <Script src="https://sdk.minepi.com/pi-sdk.js" strategy="afterInteractive" />
      <VaultDashboard />
    </>
  );
}
