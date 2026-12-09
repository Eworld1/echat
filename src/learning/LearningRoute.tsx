import React from 'react';
import { Loader2 } from 'lucide-react';
import { LearningDashboard } from './LearningDashboard';
import { useLearningAccess } from './useLearningAccess';

/** /learning: the dashboard when Learning is switched on for this person, otherwise a plain "not available". */
export const LearningRoute: React.FC = () => {
  const enabled = useLearningAccess();
  if (enabled === null) return <p className="py-16 text-center text-[#65676B]" aria-busy="true"><Loader2 size={22} className="mx-auto animate-spin" /></p>;
  if (!enabled) {
    return (
      <section className="ec-human mx-auto mt-6 max-w-md rounded-lg border border-[#DADDE1] bg-white p-6 text-center text-[#1A1A1A]" data-testid="learning-unavailable">
        <h1 className="text-xl font-bold">This page isn't available</h1>
        <p className="mt-2 text-sm text-[#65676B]">eChat Learning isn't open yet.</p>
      </section>
    );
  }
  return <LearningDashboard />;
};

export default LearningRoute;
