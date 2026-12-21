'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { NameEntryGate } from '@/components/NameEntryGate';
import { ImtinanTracker } from '@/components/ImtinanTracker';
import { shouldAutoRestoreLeaderRoute } from '@/components/PwaRouteMemory';
import {
  clearLocalMemberIdentity,
  loadLocalMemberIdentity,
  type LocalMemberIdentity
} from '@/lib/firestore-sync';

export default function HomePage() {
  const router = useRouter();
  const [hydrated, setHydrated] = useState(false);
  const [redirectingToLeader, setRedirectingToLeader] = useState(false);
  const [member, setMember] = useState<LocalMemberIdentity | null>(null);

  useEffect(() => {
    if (shouldAutoRestoreLeaderRoute()) {
      setRedirectingToLeader(true);
      router.replace('/leader');
      return;
    }
    setMember(loadLocalMemberIdentity());
    setHydrated(true);
  }, [router]);

  if (!hydrated || redirectingToLeader) {
    return (
      <div className="loading-shell">
        <div className="loading-spinner" />
        <p>{redirectingToLeader ? 'جاري فتح لوحة الليدر...' : 'جاري تحميل امتنان...'}</p>
      </div>
    );
  }

  if (!member) {
    return <NameEntryGate onEnter={(identity) => setMember(identity)} />;
  }

  return (
    <ImtinanTracker
      member={member}
      onRename={(updated) => setMember(updated)}
      onSwitchMember={() => {
        clearLocalMemberIdentity();
        setMember(null);
      }}
    />
  );
}
