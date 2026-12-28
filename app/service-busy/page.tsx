import Link from 'next/link'

export const metadata = {
  title: 'Service busy | Revalidate.ai',
  robots: { index: false, follow: false },
}

// S-8: shown when the login service did not answer in time. It makes no Supabase call,
// so it always loads, even when Supabase is down.
export default function ServiceBusyPage() {
  return (
    <div className="min-h-screen bg-[#FAFAFA] flex flex-col items-center justify-center py-12 px-4 font-sans text-zinc-900 selection:bg-red-100 selection:text-red-900">
      <div className="w-full max-w-[440px] bg-white rounded-[2.5rem] shadow-[0_8px_30px_rgb(0,0,0,0.04)] p-10 sm:p-12 text-center">
        <div className="flex justify-center mb-6">
          <span className="text-xl font-black tracking-tighter text-zinc-900 uppercase cursor-default">
            REVALIDATE<span className="text-red-700">.AI</span>
          </span>
        </div>

        <h1 className="text-3xl font-black tracking-tight text-zinc-950 mb-3">Service busy</h1>
        <p className="text-zinc-500 font-medium text-sm leading-relaxed mb-8">
          We could not reach our login service just now. Your data is safe.
          <br />
          Please wait a moment and try again.
        </p>

        <Link
          href="/dashboard"
          prefetch={false}
          className="w-full inline-block py-3.5 bg-red-700 text-white font-bold text-sm rounded-xl hover:bg-red-800 transition-all text-center"
        >
          Try again
        </Link>

        <div className="mt-6">
          <Link
            href="/"
            prefetch={false}
            className="text-sm font-bold text-zinc-500 hover:text-zinc-900 transition-colors"
          >
            Back to home
          </Link>
        </div>
      </div>
    </div>
  )
}