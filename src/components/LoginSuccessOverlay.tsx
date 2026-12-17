import { motion } from 'motion/react';

const EASE = [0.22, 1, 0.36, 1] as const;

/**
 * Brief success moment shown over the dashboard right after a fresh login.
 * The dashboard mounts and loads underneath, so this never delays real work;
 * it only softens the login -> dashboard swap. Rendered inside
 * AnimatePresence by App, which also owns the dismiss timer.
 */
export function LoginSuccessOverlay() {
  return (
    <motion.div
      role="status"
      aria-label="Login successful"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-cream-100/80 px-6 backdrop-blur-sm"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, y: -14 }}
      transition={{ duration: 0.3, ease: EASE }}
    >
      <motion.div
        className="flex w-full max-w-xs flex-col items-center rounded-3xl bg-white px-8 py-9 text-center shadow-lift ring-1 ring-cream-200/80"
        initial={{ opacity: 0, y: 16, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -10, scale: 0.98 }}
        transition={{ duration: 0.45, ease: EASE }}
      >
        <svg
          viewBox="0 0 72 72"
          fill="none"
          aria-hidden="true"
          className="h-[72px] w-[72px] text-olive-700"
        >
          <motion.circle
            cx="36"
            cy="36"
            r="32"
            stroke="currentColor"
            strokeWidth="3.5"
            strokeLinecap="round"
            style={{ rotate: -90, originX: '36px', originY: '36px' }}
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.45, ease: EASE }}
          />
          <motion.path
            d="M23 37.5 L32 46 L50 27"
            stroke="currentColor"
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.3, delay: 0.3, ease: EASE }}
          />
        </svg>
        <motion.p
          className="mt-5 font-display text-xl font-semibold tracking-tight text-ink"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.35, ease: EASE }}
        >
          Welcome back
        </motion.p>
        <motion.p
          className="mt-1 text-sm text-ink-muted"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.45, ease: EASE }}
        >
          Taking you to your dashboard…
        </motion.p>
      </motion.div>
    </motion.div>
  );
}
