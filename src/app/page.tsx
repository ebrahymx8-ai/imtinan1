'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { NameEntryGate } from '@/components/NameEntryGate';
import { ImtinanTracker } from '@/components/ImtinanTracker';
import { shouldAutoRestoreLeaderRoute } from '@/components/PwaRouteMemory';
import {
  clearLocalMemberIdentity,
  loadLocalMemberIdentity,
  saveLocalMemberIdentity,
  type LocalMemberIdentity
} from '@/lib/firestore-sync';
import {
  checkUserDocumentExists,
  ensureLegacyMemberApproved,
  getMemberAccess,
  leaderRegenerateAccessCode,
  normalizeMemberName,
  subscribeMemberAccess,
  type MemberAccessDoc
} from '@/lib/member-access';

export default function HomePage() {
  const router = useRouter();
  const [hydrated, setHydrated] = useState(false);
  const [redirectingToLeader, setRedirectingToLeader] = useState(false);
  const [member, setMember] = useState<LocalMemberIdentity | null>(null);
  const [blockedAccess, setBlockedAccess] = useState<MemberAccessDoc | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function boot() {
      if (shouldAutoRestoreLeaderRoute()) {
        setRedirectingToLeader(true);
        router.replace('/leader');
        return;
      }

      const localIdentity = loadLocalMemberIdentity();
      if (!localIdentity) {
        if (!cancelled) setHydrated(true);
        return;
      }

      try {
        const normalized = normalizeMemberName(localIdentity.name);
        const access = await getMemberAccess(normalized);

        if (cancelled) return;

        if (access) {
          if (access.status === 'kicked' || access.status === 'pending') {
            clearLocalMemberIdentity();
            setMember(null);
            setBlockedAccess(access);
            setHydrated(true);
            return;
          }

          // Approved! Ensure she has a 4-digit accessCode
          let resolvedCode = access.accessCode;
          if (!resolvedCode) {
            const generated = await leaderRegenerateAccessCode({
              uid: access.uid || localIdentity.uid,
              name: access.name || localIdentity.name
            });
            resolvedCode = generated.accessCode;
          }

          const syncedIdentity: LocalMemberIdentity = {
            uid: access.uid || localIdentity.uid,
            name: access.name || localIdentity.name,
            accessCode: resolvedCode,
            createdAtMs: access.requestedAtMs || localIdentity.createdAtMs
          };
          saveLocalMemberIdentity(syncedIdentity);
          setMember(syncedIdentity);
          setBlockedAccess(null);
          setHydrated(true);
          return;
        }

        // No memberAccess record yet: check if this is a pre-existing user already in users/{uid}
        const userExists = await checkUserDocumentExists(localIdentity.uid);
        if (cancelled) return;

        if (userExists) {
          const approvedDoc = await ensureLegacyMemberApproved(localIdentity);
          const upgraded: LocalMemberIdentity = {
            ...localIdentity,
            accessCode: approvedDoc.accessCode
          };
          saveLocalMemberIdentity(upgraded);
          setMember(upgraded);
          setBlockedAccess(null);
        } else {
          clearLocalMemberIdentity();
          setMember(null);
          setBlockedAccess(null);
        }
      } catch {
        // On transient network timeout, keep local session active; live listener will enforce kick/code on reconnect
        if (!cancelled) {
          setMember(localIdentity);
        }
      } finally {
        if (!cancelled) {
          setHydrated(true);
        }
      }
    }

    void boot();
    return () => {
      cancelled = true;
    };
  }, [router]);

  // Real-time access guard + live accessCode sync while member is inside ImtinanTracker
  useEffect(() => {
    if (!member) return;
    const normalized = normalizeMemberName(member.name);
    const unsub = subscribeMemberAccess(normalized, (liveAccess) => {
      if (!liveAccess) return;
      if (liveAccess.status === 'kicked' || liveAccess.status === 'pending') {
        clearLocalMemberIdentity();
        setMember(null);
        setBlockedAccess(liveAccess);
        return;
      }
      if (liveAccess.accessCode && liveAccess.accessCode !== member.accessCode) {
        const updated: LocalMemberIdentity = {
          ...member,
          accessCode: liveAccess.accessCode
        };
        saveLocalMemberIdentity(updated);
        setMember(updated);
      }
    });
    return () => unsub();
  }, [member]);

  if (!hydrated || redirectingToLeader) {
    return (
      <div className="loading-shell">
        <div className="loading-spinner" />
        <p>{redirectingToLeader ? 'جاري فتح لوحة الليدر...' : 'جاري تحميل امتنان...'}</p>
      </div>
    );
  }

  if (!member) {
    return (
      <NameEntryGate
        initialAccess={blockedAccess}
        onEnter={(identity) => {
          setBlockedAccess(null);
          setMember(identity);
        }}
      />
    );
  }

  return (
    <ImtinanTracker
      member={member}
      onRename={(updated) => setMember(updated)}
      onSwitchMember={() => {
        clearLocalMemberIdentity();
        setBlockedAccess(null);
        setMember(null);
      }}
    />
  );
}
