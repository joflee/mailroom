import { LogoMark, Wordmark } from "@/components/Logo";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="relative flex min-h-dvh items-center justify-center overflow-hidden px-4 py-10">
      <div className="relative w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-2">
          <LogoMark size={56} />
          <Wordmark className="text-[1.25rem]" />
        </div>
        <div className="card p-6">{children}</div>
      </div>
    </main>
  );
}
