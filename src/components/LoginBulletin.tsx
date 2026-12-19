import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ChevronRight, Megaphone } from 'lucide-react';

const bulletinMessages = [
  'QR Digital Menus. One Scan. Full Experience.',
  'Personal AI Agent in Every Department. Menu Work, Done for You.',
  'Multilingual Chat Agent. Guests Ask, Explore, Order by Command.',
  'Custom Orders. Serving Options. Add-ons. Online Pay.',
  'Live Orders. Direct Host Dashboard Control.',
];

const MESSAGE_INTERVAL = 4200;

export function LoginBulletin() {
  const [activeMessage, setActiveMessage] = useState(0);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    if (reduceMotion) return;

    const intervalId = window.setInterval(() => {
      setActiveMessage((current) => (current + 1) % bulletinMessages.length);
    }, MESSAGE_INTERVAL);

    return () => window.clearInterval(intervalId);
  }, [reduceMotion]);

  return (
    <div
      className="mx-auto flex min-h-11 w-full items-center gap-2.5 rounded-xl bg-olive-700/[0.30] px-3 py-2 shadow-sm backdrop-blur-sm sm:gap-4 sm:px-5"
      aria-label="Virgo Portals product highlights"
    >
      <Megaphone className="h-5 w-5 shrink-0 text-olive-800" aria-hidden="true" />
      <span className="h-5 w-px shrink-0 bg-ink/35" aria-hidden="true" />
      <div className="relative min-w-0 flex-1 overflow-hidden text-center">
        <AnimatePresence mode="wait" initial={false}>
          <motion.p
            key={activeMessage}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 7 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -7 }}
            transition={{ duration: reduceMotion ? 0.15 : 0.6, ease: 'easeInOut' }}
            className="text-[11px] font-semibold leading-tight text-ink sm:text-sm"
          >
            {bulletinMessages[activeMessage]}
          </motion.p>
        </AnimatePresence>
      </div>
      <ChevronRight className="h-4 w-4 shrink-0 text-ink/70" aria-hidden="true" />
    </div>
  );
}
