--------------------------- MODULE LeaderTriggers ---------------------------
(***************************************************************************)
(* Leader election and singleton trigger arming of @antelopejs/dms-       *)
(* automation in redis mode (src/cluster/leader.ts, src/index.ts,         *)
(* src/runtime/subscriptions.ts, src/runtime/reconcile.ts).               *)
(*                                                                         *)
(* Each instance runs the leader tick every TTL/3 (leader.ts:11, 250): it *)
(* renews the key `dms-automation:leader` while it believes it holds it,  *)
(* or tries SET NX PX otherwise. Winning or losing queues a reconcile on  *)
(* the instance's serial queue (subscriptions.ts:74-76, 241-250), and the *)
(* reconcile arms the singleton triggers only when it reads leadership    *)
(* (reconcile.ts:270-299). destroy() stops the election, the bus, and     *)
(* tears the handles down, then releases the key (index.ts:186-190).     *)
(*                                                                         *)
(* One Redis round trip, applied and answered, is one step. Time moves in *)
(* ticks; one tick is TTL/3, so the key lives TTL ticks. An instance can  *)
(* stall: it simply takes no step while time passes.                      *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  Instances,    \* processes running the module in redis mode
  TTL,          \* TTL_MS (leader.ts:9), in ticks of TICK_MS = TTL_MS / 3
  MaxErrors,    \* Redis commands that fail in one behaviour
  MaxExternal,  \* reconciles a bus message or a procedure edit queues
  MaxStops,     \* instances that run destroy()
  MaxTime       \* the last tick

None == "none"

VARIABLES
  now,      \* Date.now(), in ticks
  owner,    \* the instance id stored at dms-automation:leader, or None
  expires,  \* the tick the key expires at
  holds,    \* holdsLock of each instance (leader.ts:37)
  lastHeld, \* lastHeldAt of each instance: when its last confirmed command was sent (leader.ts:57)
  sent,     \* when the in-flight tick sent its command, 0 once answered (leader.ts:205)
  confirmed, \* when the last confirmed hold was answered: confirmedAt (leader.ts:64)
  due,      \* the interval fired since the last runTick (leader.ts:250)
  pc,       \* where each instance's in-flight tick is (leader.ts:199-222)
  ticket,   \* the reconcile a step-down awaits
  queued,   \* reconciles queued on each instance's serial queue
  done,     \* reconciles that finished
  rpc,      \* the reconcile running now: "none", or "apply" once it read leadership
  rsnap,    \* the leadership that reconcile read (reconcile.ts:274)
  tdAt,     \* the queue position of destroy()'s second teardown, or 0 (subscriptions.ts:489)
  armed,    \* whether the instance's singleton trigger handle is armed
  life,     \* "running", "stopping" or "stopped"
  spc,      \* where destroy() is (index.ts:186-190, leader.ts:264-304)
  errors,
  external,
  stops

vars == <<now, owner, expires, holds, lastHeld, sent, confirmed, due, pc, ticket, queued, done,
          rpc, rsnap, tdAt, armed, life, spc, errors, external, stops>>

PCs == {"idle", "renew", "set", "lateRelease", "stepDownWait"}
SPCs == {"none", "wait", "release", "bus", "deactivate", "done"}

Init ==
  /\ now = 0
  /\ owner = None /\ expires = 0
  /\ holds = [i \in Instances |-> FALSE]
  /\ lastHeld = [i \in Instances |-> 0]
  /\ sent = [i \in Instances |-> 0]
  /\ confirmed = [i \in Instances |-> 0]
  /\ due = [i \in Instances |-> TRUE]                          \* leader.ts:249
  /\ pc = [i \in Instances |-> "idle"]
  /\ ticket = [i \in Instances |-> 0]
  /\ queued = [i \in Instances |-> 0]
  /\ done = [i \in Instances |-> 0]
  /\ rpc = [i \in Instances |-> "none"]
  /\ rsnap = [i \in Instances |-> FALSE]
  /\ tdAt = [i \in Instances |-> 0]
  /\ armed = [i \in Instances |-> FALSE]
  /\ life = [i \in Instances |-> "running"]
  /\ spc = [i \in Instances |-> "none"]
  /\ errors = 0 /\ external = 0 /\ stops = 0

TypeOK ==
  /\ now \in 0..MaxTime
  /\ owner \in Instances \cup {None}
  /\ \A i \in Instances :
       /\ pc[i] \in PCs /\ spc[i] \in SPCs
       /\ rpc[i] \in {"none", "apply"}
       /\ done[i] <= queued[i]
       /\ life[i] \in {"running", "stopping", "stopped"}

KeyFree == owner = None \/ expires <= now

(* isLeader(): the belief, bounded by the lease of the last confirmed     *)
(* hold (leader.ts:74-76, 84-86).                                         *)
Leads(i) == holds[i] /\ now - lastHeld[i] < TTL

(* A promotion queues one reconcile on i's serial queue and ends the tick: *)
(* the ticks go on renewing while it arms (startPromotion).               *)
Promote(i) ==
  /\ queued' = [queued EXCEPT ![i] = @ + 1]
  /\ pc' = [pc EXCEPT ![i] = "idle"]
  /\ UNCHANGED ticket

(* A step-down queues one too, and the tick awaits it.                   *)
StepDown(i) ==
  /\ queued' = [queued EXCEPT ![i] = @ + 1]
  /\ ticket' = [ticket EXCEPT ![i] = queued[i] + 1]
  /\ pc' = [pc EXCEPT ![i] = "stepDownWait"]

Steady == UNCHANGED <<now, due, armed, life, spc, external, stops, rpc, rsnap, tdAt, done>>

(* ------------------------------ the tick -------------------------------- *)

(* runTick skips while a tick is in flight (leader.ts:230-231, 200). A   *)
(* holder sends the owner-checked renew, a follower SET NX PX            *)
(* and notes when it sent it (lines 205-209, 151-159, 174-179).        *)
RunTick(i) ==
  /\ life[i] = "running"
  /\ due[i]
  /\ due' = [due EXCEPT ![i] = FALSE]
  /\ pc' = IF pc[i] # "idle" THEN pc
           ELSE [pc EXCEPT ![i] = IF holds[i] THEN "renew" ELSE "set"]
  /\ sent' = IF pc[i] # "idle" THEN sent ELSE [sent EXCEPT ![i] = now]
  /\ UNCHANGED <<now, owner, expires, holds, lastHeld, confirmed, ticket, queued, done,
                 rpc, rsnap, tdAt, armed, life, spc, errors, external, stops>>

(* RENEW_LUA extends the key only while it is still ours (leader.ts:20-21). *)
(* Renewed: lastHeldAt moves to the send time and confirmedAt to the      *)
(* answer, and a renew answered after the lease ran out promotes again    *)
(* (lines 160-164, 210). Answered 0: step down, which clears holdsLock    *)
(* and awaits the reconcile onLostLeadership queues (lines 166-167, 211,  *)
(* 83-89). A Redis error steps down only once TTL passed since the last   *)
(* confirmed answer (lines 64, 212-218). Once halt() began, an answer or  *)
(* an error ends the tick and leaves the lock to stop (lines 159, 214).   *)
RenewReply(i) ==
  /\ pc[i] = "renew"
  /\ \/ /\ life[i] # "running"
        /\ expires' = IF owner = i /\ expires > now THEN now + TTL ELSE expires
        /\ pc' = [pc EXCEPT ![i] = "idle"]
        /\ UNCHANGED <<owner, holds, lastHeld, confirmed, ticket, queued, errors>>
     \/ /\ life[i] = "running"
        /\ owner = i /\ expires > now
        /\ expires' = now + TTL
        /\ lastHeld' = [lastHeld EXCEPT ![i] = sent[i]]
        /\ confirmed' = [confirmed EXCEPT ![i] = now]
        /\ IF now - lastHeld[i] < TTL
           THEN /\ pc' = [pc EXCEPT ![i] = "idle"]
                /\ UNCHANGED <<ticket, queued>>
           ELSE Promote(i)
        /\ UNCHANGED <<owner, holds, errors>>
     \/ /\ life[i] = "running"
        /\ ~(owner = i /\ expires > now)
        /\ holds' = [holds EXCEPT ![i] = FALSE]
        /\ StepDown(i)
        /\ UNCHANGED <<owner, expires, lastHeld, confirmed, errors>>
     \/ /\ life[i] = "running"
        /\ errors < MaxErrors
        /\ errors' = errors + 1
        /\ IF holds[i] /\ now - confirmed[i] > TTL
           THEN /\ holds' = [holds EXCEPT ![i] = FALSE]
                /\ StepDown(i)
           ELSE /\ pc' = [pc EXCEPT ![i] = "idle"]
                /\ UNCHANGED <<holds, ticket, queued>>
        /\ UNCHANGED <<owner, expires, lastHeld, confirmed>>
  /\ sent' = [sent EXCEPT ![i] = 0]
  /\ Steady

(* SET NX PX answers OK on a free key: holdsLock is set, lastHeldAt to   *)
(* the send time and confirmedAt to the answer, then promote queues the    *)
(* reconcile of onBecameLeader (leader.ts:174-190, 210, 116-132).     *)
(* Once halt() began, the tick takes no hold and releases the key it won  *)
(* (lines 182-185). A taken key ends the tick. A Redis error ends it too, *)
(* since the instance holds nothing (195-201).                            *)
SetReply(i) ==
  /\ pc[i] = "set"
  /\ \/ /\ KeyFree /\ life[i] = "running"
        /\ owner' = i /\ expires' = now + TTL
        /\ holds' = [holds EXCEPT ![i] = TRUE]
        /\ lastHeld' = [lastHeld EXCEPT ![i] = sent[i]]
        /\ confirmed' = [confirmed EXCEPT ![i] = now]
        /\ Promote(i)
        /\ UNCHANGED errors
     \/ /\ KeyFree /\ life[i] # "running"
        /\ owner' = i /\ expires' = now + TTL
        /\ pc' = [pc EXCEPT ![i] = "lateRelease"]
        /\ UNCHANGED <<holds, lastHeld, confirmed, ticket, queued, errors>>
     \/ /\ ~KeyFree
        /\ pc' = [pc EXCEPT ![i] = "idle"]
        /\ UNCHANGED <<owner, expires, holds, lastHeld, confirmed, ticket, queued, errors>>
     \/ /\ errors < MaxErrors
        /\ errors' = errors + 1
        /\ pc' = [pc EXCEPT ![i] = "idle"]
        /\ UNCHANGED <<owner, expires, holds, lastHeld, confirmed, ticket, queued>>
  /\ sent' = [sent EXCEPT ![i] = 0]
  /\ Steady

(* RELEASE_LUA deletes the key the late SET won, if it is still ours.     *)
LateRelease(i) ==
  /\ pc[i] = "lateRelease"
  /\ IF owner = i /\ expires > now
     THEN owner' = None /\ expires' = 0
     ELSE UNCHANGED <<owner, expires>>
  /\ pc' = [pc EXCEPT ![i] = "idle"]
  /\ UNCHANGED <<now, holds, lastHeld, sent, confirmed, due, ticket, queued, done, rpc, rsnap,
                 tdAt, armed, life, spc, errors, external, stops>>

(* The reconcile the step-down queued has finished.                       *)
TickDone(i) ==
  /\ pc[i] = "stepDownWait"
  /\ done[i] >= ticket[i]
  /\ pc' = [pc EXCEPT ![i] = "idle"]
  /\ UNCHANGED <<now, owner, expires, holds, lastHeld, sent, confirmed, due, ticket, queued, done,
                 rpc, rsnap, tdAt, armed, life, spc, errors, external, stops>>

(* ------------------------------ reconcile ------------------------------- *)

(* The next queued reconcile reads the procedures, then snapshots          *)
(* leadership once for the whole pass (reconcile.ts:270-274), reading isLeader(). The queue   *)
(* entry of destroy()'s teardown is not a reconcile.                      *)
ReconcileRead(i) ==
  /\ rpc[i] = "none"
  /\ done[i] < queued[i]
  /\ done[i] + 1 # tdAt[i]
  /\ rpc' = [rpc EXCEPT ![i] = "apply"]
  /\ rsnap' = [rsnap EXCEPT ![i] = Leads(i) /\ life[i] = "running"]
  /\ UNCHANGED <<now, owner, expires, holds, lastHeld, sent, confirmed, due, pc, ticket, queued, done,
                 tdAt, armed, life, spc, errors, external, stops>>

(* It arms the singleton when it read leadership and tears it down        *)
(* otherwise (reconcile.ts:274-294, 96-165).                               *)
ReconcileApply(i) ==
  /\ rpc[i] = "apply"
  /\ armed' = [armed EXCEPT ![i] = rsnap[i]]
  /\ rpc' = [rpc EXCEPT ![i] = "none"]
  /\ done' = [done EXCEPT ![i] = @ + 1]
  /\ UNCHANGED <<now, owner, expires, holds, lastHeld, sent, confirmed, due, pc, ticket, queued,
                 rsnap, tdAt, life, spc, errors, external, stops>>

(* A peer's edit on the bus, or a procedure edit here, queues a reconcile *)
(* (subscriptions.ts:174-187, 251-256, 280-297).                         *)
External(i) ==
  /\ external < MaxExternal
  /\ external' = external + 1
  /\ queued' = [queued EXCEPT ![i] = @ + 1]
  /\ UNCHANGED <<now, owner, expires, holds, lastHeld, sent, confirmed, due, pc, ticket, done,
                 rpc, rsnap, tdAt, armed, life, spc, errors, stops>>

(* ------------------------------ destroy --------------------------------- *)

(* destroy() points the leadership source at false, then leader.halt()   *)
(* clears the interval and bumps the generation (index.ts:186-187,        *)
(* leader.ts:264-269, 284-287).                                           *)
StopBegin(i) ==
  /\ life[i] = "running"
  /\ stops < MaxStops
  /\ stops' = stops + 1
  /\ life' = [life EXCEPT ![i] = "stopping"]
  /\ spc' = [spc EXCEPT ![i] = "wait"]
  /\ due' = [due EXCEPT ![i] = FALSE]
  /\ UNCHANGED <<now, owner, expires, holds, lastHeld, sent, confirmed, pc, ticket, queued, done,
                 rpc, rsnap, tdAt, armed, errors, external>>

(* halt() awaits the in-flight tick, but at most SHUTDOWN_GRACE_MS        *)
(* (leader.ts:270, 253-262): a promotion or step-down may still be running *)
(* when it moves on. The model assumes each Redis round trip answers       *)
(* within that grace, so the wait outlasts the tick's commands.           *)
StopWait(i) ==
  /\ spc[i] = "wait"
  /\ pc[i] \notin {"renew", "set", "lateRelease"}
  /\ spc' = [spc EXCEPT ![i] = "bus"]
  /\ UNCHANGED <<now, owner, expires, holds, lastHeld, sent, confirmed, due, pc, ticket, queued, done,
                 rpc, rsnap, tdAt, armed, life, errors, external, stops>>

(* destroy() then awaits bus.close(); _deactivateAll tears every handle   *)
(* down at once and queues a second teardown on the reconcile queue       *)
(* (index.ts:188-189, subscriptions.ts:485-489).                          *)
StopBus(i) ==
  /\ spc[i] = "bus"
  /\ spc' = [spc EXCEPT ![i] = "deactivate"]
  /\ armed' = [armed EXCEPT ![i] = FALSE]
  /\ queued' = [queued EXCEPT ![i] = @ + 1]
  /\ tdAt' = [tdAt EXCEPT ![i] = queued[i] + 1]
  /\ UNCHANGED <<now, owner, expires, holds, lastHeld, sent, confirmed, due, pc, ticket, done,
                 rpc, rsnap, life, errors, external, stops>>

(* After every reconcile queued before it, the second teardown runs. The   *)
(* wait for it is capped (subscriptions.ts:488-498); the model assumes    *)
(* the pending reconciles settle within that cap.                         *)
StopDeactivate(i) ==
  /\ spc[i] = "deactivate"
  /\ rpc[i] = "none"
  /\ done[i] + 1 = tdAt[i]
  /\ armed' = [armed EXCEPT ![i] = FALSE]
  /\ done' = [done EXCEPT ![i] = @ + 1]
  /\ spc' = [spc EXCEPT ![i] = "release"]
  /\ UNCHANGED <<now, owner, expires, holds, lastHeld, sent, confirmed, due, pc, ticket, queued,
                 rpc, rsnap, tdAt, life, errors, external, stops>>

(* Last, leader.stop() releases the key while it still believes it holds  *)
(* it and the key is ours, within a grace of its own; then holdsLock is   *)
(* cleared and destroy() returns (index.ts:190, leader.ts:295-303, 23-24). *)
StopRelease(i) ==
  /\ spc[i] = "release"
  /\ IF holds[i] /\ owner = i /\ expires > now
     THEN owner' = None /\ expires' = 0
     ELSE UNCHANGED <<owner, expires>>
  /\ holds' = [holds EXCEPT ![i] = FALSE]
  /\ spc' = [spc EXCEPT ![i] = "done"]
  /\ life' = [life EXCEPT ![i] = "stopped"]
  /\ UNCHANGED <<now, lastHeld, sent, confirmed, due, pc, ticket, queued, done, rpc, rsnap, tdAt,
                 armed, errors, external, stops>>

(* ------------------------------ the clock ------------------------------- *)

(* One TICK_MS passes: the interval of every running instance fires.     *)
Tick ==
  /\ now < MaxTime
  /\ now' = now + 1
  /\ due' = [i \in Instances |-> IF life[i] = "running" THEN TRUE ELSE due[i]]
  /\ UNCHANGED <<owner, expires, holds, lastHeld, sent, confirmed, pc, ticket, queued, done,
                 rpc, rsnap, tdAt, armed, life, spc, errors, external, stops>>

Busy ==
  \/ \E i \in Instances :
       \/ RunTick(i) \/ RenewReply(i) \/ SetReply(i) \/ LateRelease(i)
       \/ TickDone(i)
       \/ ReconcileRead(i) \/ ReconcileApply(i) \/ External(i)
       \/ StopBegin(i) \/ StopWait(i) \/ StopRelease(i) \/ StopBus(i)
       \/ StopDeactivate(i)
  \/ Tick

(* Once nothing can happen, the system stays as it is. This step keeps   *)
(* /statechart from reading the end as a deadlock.                       *)
Settled == ~ENABLED Busy /\ UNCHANGED vars

Next == Busy \/ Settled

Spec == Init /\ [][Next]_vars

InstanceSymmetry == Permutations(Instances)

(* ------------------------------- rules --------------------------------- *)

(* At most one instance has the singleton triggers armed.                *)
AtMostOneArmed == \A i, j \in Instances : armed[i] /\ armed[j] => i = j

(* An armed singleton fires only while its instance leads (reconcile.ts:  *)
(* 336-342): at most one instance would run a singleton that fires now.   *)
AtMostOneFires ==
  \A i, j \in Instances : armed[i] /\ Leads(i) /\ armed[j] /\ Leads(j) => i = j

(* An armed instance believes it holds the lock.                         *)
ArmedImpliesBelief == \A i \in Instances : armed[i] => holds[i]

(* Once destroy() returned, the instance is disarmed and holds no key.   *)
StopDisarms ==
  \A i \in Instances : life[i] = "stopped" =>
    /\ ~armed[i]
    /\ ~holds[i]
    /\ ~(owner = i /\ expires > now)

=============================================================================
