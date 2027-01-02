<!-- https://github.com/anchetaWern/RNMemory/blob/master/app/screens/Game.js -->
<script lang="ts">
    import { onMount } from "svelte";

    import { useMachine } from "@xstate/svelte";

    import Pusher from "pusher-js";
    import * as PusherTypes from "pusher-js";

    import {
        States,
        Events,
        simonMachine,
        SimonModes,
    } from "../lib/simonLogic";
    import { sleep } from "../lib/sleep";
    import { validateClientEvent } from "../lib/clientEvents";
    import {
        connectionDecision,
        duelEndDecision,
        hasUnexpectedMember,
        inviteDisplayName,
        opponentFromInvite,
        pairRoles,
        parseInvite,
        parseInviteReply,
        parseRemoteClick,
        removeMember,
        resolveDisplayName,
        resubscribeAbsenceDecision,
        rosterFromSnapshot,
        upsertMember,
        winningInvite,
        type DuelEndReason,
        type Invite,
        type LobbyMember,
    } from "../lib/duelProtocol";

    /** @type {import('./$types').LayoutData} */
    let { data } = $props();

    function reductOnProd(stringable: any): string {
        if (import.meta.env.PROD) {
            return "REDUCTED";
        }
        return `${stringable}`;
    }

    const { snapshot, send: simonSend, actorRef: simonService } = useMachine(simonMachine);
    const simonState = $derived($snapshot.value);
    const simonContext = $derived($snapshot.context);

    $effect(() => {
        const unsubTransition = simonService.subscribe(async (state: any) => {
            console.log(
                `${state.value}\n\tsequence: ${reductOnProd(
                    state.context.sequence
                )}\n\tcurrent: ${reductOnProd(state.context.currentSequence)}`
            );
            console.log(`\tmode: ${state.context.mode}`);
            switch (state.value) {
                case States.WaitingForUser:
                    if (
                        state.context.sequence.length > 0 &&
                        state.context.currentSequence.length === 0
                    ) {
                        // capture before the cue sleeps, so a teardown
                        // during the cue still cancels this playback
                        const generation = playbackGeneration;
                        await withUserInputDisabled(async () => {
                            allActive = true;
                            await sleep(show_press_gap);
                            allActive = false;
                            await sleep(show_press_gap);
                            await playSequence(state.context.sequence, generation);
                        });
                    }
                    break;
                case States.WaitingForOpponent:
                    disabled = true;
                    break;
                case States.Win:
                case States.Fail:
                    if (state.value === States.Win) {
                        onWin();
                    } else {
                        onFail();
                    }
                    disabled = true;
                    // duel endgame: tell the opponent, then tear the match
                    // down keeping the lobby connection for a rematch; the
                    // terminal alert below still owns Win/Fail presentation
                    if (matchChannel != null) {
                        endDuel("self-ended");
                    }
                    // a loss raises the persistent error alert; a win keeps
                    // the success styling and auto-hides after 4 seconds
                    alert_data = {
                        title: state.value,
                        msg: null,
                        type: state.value === States.Win ? "info" : "error",
                        timeout: state.value === States.Win ? 4000 : 0,
                    };

                    if (isDaily != null) {
                        setGameMode(SimonModes.Solo);
                    }
                    forceHideStartButton = false;
                    break;
                default:
                    break;
            }
        });

        simonService.start();

        return () => {
            unsubTransition.unsubscribe();
        };
    });

    let is_game_off = $derived(
        simonState === States.Off ||
        simonState === States.Fail ||
        simonState === States.Win
    );

    let notes = [440, 261, 329, 392];
    let show_press_duration = 500;
    let show_press_gap = 500;

    let disabled = $state(true);
    let allActive = $state(false);
    let colorActive = $state("");
    let input_username = $state("");

    const STEP_MIN = 1;
    const STEP_MAX = 10;
    let step = $state(STEP_MIN);
    let stepClamped = $derived(Math.min(Math.max(step, STEP_MIN), STEP_MAX));
    $effect(() => {
        step = stepClamped;
        simonSend({ type: Events.SetStep, step: step });
    });

    // audio vars, inited on onMount. see "onMount audioContext"
    let oscillator: OscillatorNode | null = $state(null);
    let gainNode: GainNode | null = $state(null);
    let audioContextInited = $state(false);
    let initAudioContext = () => {
        audioContextInited = true;
    };

    // pusher connection vars: presence lobby for discovery, one presence
    // match channel per duel. Pusher is constructed only in connect(),
    // which runs only after Duel mode is chosen, so solo stays hermetic.
    let pusher: Pusher | null = $state(null);
    let lobbyChannel: PusherTypes.PresenceChannel | null = $state(null);
    let matchChannel: PusherTypes.PresenceChannel | null = $state(null);
    let roster = $state<LobbyMember[]>([]);
    let opponentUserId = $state<string | null>(null);
    let opponentName = $state<string | null>(null);
    let myUserId = $state<string | null>(null);
    let myName = $state("");
    let duelConnection = $state<"disconnected" | "connecting" | "ready" | "error">(
        "disconnected"
    );
    let reconnecting = $state(false);
    let pendingOutgoing = $state<Invite | null>(null);
    let pendingIncoming = $state<Invite | null>(null);
    let inviteTargetName = $state("");
    let inviteError = $state<string | null>(null);
    let inviteAmbiguous = $state<LobbyMember[]>([]);
    let duelEnded = true;
    let duelStarted = false;
    let expectedOpponentUserId: string | null = null;
    let opponentSeenInMatch = false;
    let playbackGeneration = 0;
    let lobbyBindsAttached = false;
    let matchBindsAttached = false;
    let intentionalDisconnect = false;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const GRACE_MS = 25_000;
    let pendingMatchTimer: ReturnType<typeof setTimeout> | null = null;
    const PAIRING_TIMEOUT_MS = 15_000;

    function newConnectionId(): string {
        return typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }

    function clearGraceTimer() {
        if (graceTimer != null) {
            clearTimeout(graceTimer);
            graceTimer = null;
        }
    }

    function armGraceTimer() {
        if (matchChannel == null) {
            return;
        }
        clearGraceTimer();
        graceTimer = setTimeout(() => {
            graceTimer = null;
            if (duelEnded || matchChannel == null) {
                return;
            }
            // an unsubscribed channel has no trustworthy member snapshot
            // (pusher-js resets members on disconnect): that is our own
            // connection being down, not the opponent leaving
            if (!matchChannel.subscribed) {
                endDuel("connection-lost");
                return;
            }
            // a resubscribe-absence re-arm ends as opponent-left only if
            // the opponent is still missing at expiry; presence clears it
            const decision = resubscribeAbsenceDecision({
                expectedOpponentId: expectedOpponentUserId,
                opponentSeen: duelStarted || opponentSeenInMatch,
                members: presenceMembers(matchChannel),
                graceExpired: true,
            });
            if (decision === "end") {
                endDuel("opponent-left");
            } else if (decision === "clear") {
                reconcileInputLock();
            } else {
                endDuel("connection-lost");
            }
        }, GRACE_MS);
    }

    function clearPendingMatchTimer() {
        if (pendingMatchTimer != null) {
            clearTimeout(pendingMatchTimer);
            pendingMatchTimer = null;
        }
    }

    function armPendingMatchTimer() {
        clearPendingMatchTimer();
        pendingMatchTimer = setTimeout(() => {
            pendingMatchTimer = null;
            if (!duelEnded && !duelStarted && matchChannel != null) {
                endDuel("pairing-timeout");
            }
        }, PAIRING_TIMEOUT_MS);
    }

    function endDuel(reason: DuelEndReason) {
        try {
            if (duelEnded) {
                return;
            }
            duelEnded = true;
            playbackGeneration++;
            clearGraceTimer();
            clearPendingMatchTimer();
            const snap = simonService.getSnapshot();
            const decision = duelEndDecision(String(snap.value), reason);
            if (reason === "self-ended" && matchChannel != null) {
                try {
                    const ok = matchChannel.trigger("client-ioendgame", {
                        state: snap.value,
                    });
                    if (ok === false) {
                        console.warn("duel endgame trigger not delivered");
                    }
                } catch (err) {
                    console.error("duel endgame trigger failed", err);
                }
            }
            if (decision.abort) {
                simonSend({ type: Events.Abort });
            }
            if (decision.showAlert) {
                alert_data = {
                    title:
                        reason === "opponent-left"
                            ? "Opponent left"
                            : reason === "pairing-timeout"
                              ? "Opponent didn't join"
                              : "Connection lost",
                    msg:
                        reason === "opponent-left"
                            ? "Your opponent disconnected."
                            : reason === "pairing-timeout"
                              ? "The duel ended before your opponent joined."
                              : "The connection dropped and the duel ended.",
                    type: "error",
                    timeout: 0,
                };
            }
            if (matchChannel != null && pusher != null) {
                try {
                    pusher.unsubscribe(matchChannel.name);
                } catch (err) {
                    console.error("match unsubscribe failed", err);
                }
            }
            matchChannel = null;
            matchBindsAttached = false;
            expectedOpponentUserId = null;
            opponentSeenInMatch = false;
            opponentUserId = null;
            opponentName = null;
            pendingOutgoing = null;
            pendingIncoming = null;
            inviteAmbiguous = [];
            inviteError = null;
            duelStarted = false;
            reconnecting = false;
            forceHideStartButton = false;
            disabled = true;
        } catch (err) {
            console.error("endDuel failed", err);
        }
    }

    function presenceMembers(channel: any): LobbyMember[] {
        const out: LobbyMember[] = [];
        try {
            channel?.members?.each((m: any) => {
                if (m?.id) {
                    out.push({
                        userId: String(m.id),
                        name: typeof m.info?.name === "string" ? m.info.name : String(m.id),
                    });
                }
            });
        } catch (err) {
            console.error("presence members read failed", err);
        }
        return out;
    }

    function refreshOpponentFromMatch(): LobbyMember[] {
        if (matchChannel == null || myUserId == null) {
            return [];
        }
        const members = presenceMembers(matchChannel);
        const expected = members.find((m) => m.userId === expectedOpponentUserId);
        if (expected) {
            opponentUserId = expected.userId;
            opponentName = expected.name;
            opponentSeenInMatch = true;
        }
        return members;
    }

    function endDuelForUnexpectedMember() {
        console.error("unexpected player in match channel — ending duel");
        endDuel("opponent-ended");
        alert_data = {
            title: "Duel ended",
            msg: "An unexpected player joined the match.",
            type: "error",
            timeout: 0,
        };
    }

    function maybeStartDuel() {
        try {
            if (duelEnded || duelStarted || matchChannel == null || myUserId == null) {
                return;
            }
            const members = refreshOpponentFromMatch();
            if (
                expectedOpponentUserId == null ||
                !members.some((m) => m.userId === expectedOpponentUserId)
            ) {
                return;
            }
            if (hasUnexpectedMember(members, myUserId, expectedOpponentUserId)) {
                endDuelForUnexpectedMember();
                return;
            }
            const stateValue = simonService.getSnapshot().value;
            if (
                stateValue !== States.Off &&
                stateValue !== States.Fail &&
                stateValue !== States.Win
            ) {
                return;
            }
            const roles = pairRoles(myUserId, expectedOpponentUserId);
            duelStarted = true;
            clearPendingMatchTimer();
            pendingOutgoing = null;
            pendingIncoming = null;
            inviteAmbiguous = [];
            inviteError = null;
            forceHideStartButton = true;
            disabled = !roles.myTurn;
            alert_data = {
                title: "Paired",
                msg: opponentName,
                type: "info",
                timeout: 4000,
            };
            simonSend({ type: Events.Start, myTurn: roles.myTurn });
        } catch (err) {
            console.error("maybeStartDuel failed", err);
        }
    }

    function bindMatchChannel(channel: PusherTypes.PresenceChannel) {
        if (matchBindsAttached) {
            return;
        }
        matchBindsAttached = true;
        channel.bind("pusher:subscription_error", (status: any) => {
            console.error("match subscription error", status);
            if (!duelEnded) {
                endDuel("connection-lost");
            }
        });
        channel.bind("pusher:subscription_succeeded", () => {
            try {
                const members = presenceMembers(channel);
                // no member_removed is replayed after an outage, so an
                // opponent who left while we were offline shows up only
                // as an absence in this fresh snapshot; absence alone
                // only re-arms grace (both sides may be mid-reconnect)
                const absence = resubscribeAbsenceDecision({
                    expectedOpponentId: expectedOpponentUserId,
                    opponentSeen: duelStarted || opponentSeenInMatch,
                    members: members,
                    graceExpired: false,
                });
                if (absence === "rearm") {
                    armGraceTimer();
                    return;
                }
                if (absence === "clear") {
                    clearGraceTimer();
                }
                if (
                    myUserId != null &&
                    hasUnexpectedMember(members, myUserId, expectedOpponentUserId)
                ) {
                    endDuelForUnexpectedMember();
                    return;
                }
                refreshOpponentFromMatch();
                maybeStartDuel();
                reconcileInputLock();
            } catch (err) {
                console.error("match subscription handling failed", err);
            }
        });
        channel.bind("pusher:member_added", (member: any) => {
            try {
                if (member?.id && String(member.id) === expectedOpponentUserId) {
                    opponentUserId = String(member.id);
                    opponentName =
                        typeof member.info?.name === "string" ? member.info.name : null;
                    opponentSeenInMatch = true;
                    clearGraceTimer();
                } else if (member?.id && String(member.id) !== myUserId) {
                    endDuelForUnexpectedMember();
                    return;
                }
                maybeStartDuel();
                reconcileInputLock();
            } catch (err) {
                console.error("match member_added handling failed", err);
            }
        });
        channel.bind("pusher:member_removed", (member: any) => {
            try {
                if (member?.id && member.id === opponentUserId) {
                    endDuel("opponent-left");
                }
            } catch (err) {
                console.error("match member_removed handling failed", err);
            }
        });
        channel.bind("client-ioclicked", (data: any, metadata: any) => {
            try {
                const snap = simonService.getSnapshot();
                const opt = parseRemoteClick(
                    data,
                    snap.context.opts,
                    metadata,
                    opponentUserId ?? undefined
                );
                if (opt === null) {
                    console.error("ignoring malformed duel click");
                    return;
                }
                if (snap.value === States.WaitingForOpponent) {
                    simonSend({ type: Events.Click, opt: opt });
                } else {
                    console.error("not expecting opponent play");
                }
            } catch (err) {
                console.error("duel click handling failed", err);
            }
        });
        channel.bind("client-ioendgame", (data: any, metadata: any) => {
            try {
                if (!validateClientEvent(data, metadata, opponentUserId ?? undefined)) {
                    console.error("ignoring malformed duel endgame");
                    return;
                }
                endDuel("opponent-ended");
            } catch (err) {
                console.error("duel endgame handling failed", err);
            }
        });
    }

    function joinGame(invite: Invite) {
        try {
            if (pusher == null || myUserId == null) {
                return;
            }
            const channelName = `presence-game-${invite.gameId}`;
            if (matchChannel?.name === channelName) {
                return;
            }
            duelEnded = false;
            duelStarted = false;
            matchBindsAttached = false;
            pendingOutgoing = null;
            pendingIncoming = null;
            inviteAmbiguous = [];
            inviteError = null;
            // only the invite's other party may ever be the opponent:
            // anyone else who learns this gameId is not a player here
            expectedOpponentUserId = opponentFromInvite(invite, myUserId);
            opponentUserId = expectedOpponentUserId;
            opponentName = null;
            opponentSeenInMatch = false;
            matchChannel = pusher.subscribe(
                channelName
            ) as PusherTypes.PresenceChannel;
            bindMatchChannel(matchChannel);
            armPendingMatchTimer();
            forceHideStartButton = true;
        } catch (err) {
            console.error("joinGame failed", err);
        }
    }

    function sendInvite(member: LobbyMember) {
        try {
            if (lobbyChannel == null || myUserId == null) {
                return;
            }
            const invite: Invite = {
                inviteId: newConnectionId(),
                gameId: newConnectionId(),
                fromUserId: myUserId,
                toUserId: member.userId,
                fromName: myName,
            };
            forceHideStartButton = true;
            const ok = lobbyChannel.trigger("client-duel-invite", invite);
            if (ok === false) {
                console.warn("duel invite trigger not delivered");
                forceHideStartButton = false;
                alert_data = {
                    title: "Error",
                    msg: "Invite could not be sent. Check your connection and try again.",
                    type: "error",
                    timeout: 0,
                };
                return;
            }
            pendingOutgoing = invite;
            // counter-inviting while holding their invite: keep only
            // the tie-break winner, mirroring the other side's handler
            let incomingWon = false;
            if (pendingIncoming != null) {
                if (winningInvite(invite, pendingIncoming) === pendingIncoming) {
                    pendingOutgoing = null;
                    incomingWon = true;
                } else {
                    pendingIncoming = null;
                }
            }
            inviteError = null;
            inviteAmbiguous = [];
            alert_data = incomingWon
                ? {
                      title: "Duel invite",
                      msg: `${inviteDisplayName(roster, pendingIncoming!)} invited you — open settings to accept`,
                      type: "info",
                      timeout: 4000,
                  }
                : {
                      title: "Invite sent",
                      msg: member.name,
                      type: "info",
                      timeout: 4000,
                  };
        } catch (err) {
            console.error("sendInvite failed", err);
            forceHideStartButton = false;
            alert_data = {
                title: "Error",
                msg: "Invite could not be sent. Check your connection and try again.",
                type: "error",
                timeout: 0,
            };
        }
    }

    function inviteByName() {
        const name = inviteTargetName.trim();
        inviteError = null;
        inviteAmbiguous = [];
        if (name.length === 0) {
            inviteError = "Enter a name to invite";
            return;
        }
        const resolved = resolveDisplayName(roster, name, myUserId ?? "");
        if (resolved.kind === "none") {
            inviteError = `"${name}" is not online`;
            return;
        }
        if (resolved.kind === "ambiguous") {
            inviteAmbiguous = resolved.matches;
            return;
        }
        sendInvite(resolved.member);
    }

    function cancelOutgoing() {
        const invite = pendingOutgoing;
        if (invite == null) {
            return;
        }
        try {
            const ok =
                lobbyChannel != null
                    ? lobbyChannel.trigger("client-duel-decline", {
                          inviteId: invite.inviteId,
                      })
                    : false;
            if (ok === false) {
                console.warn("invite cancel trigger not delivered");
                alert_data = {
                    title: "Error",
                    msg: "Could not cancel the invite. Check your connection and try again.",
                    type: "error",
                    timeout: 0,
                };
                return;
            }
        } catch (err) {
            console.error("invite cancel trigger failed", err);
            return;
        }
        pendingOutgoing = null;
        forceHideStartButton = false;
    }

    function declineIncoming() {
        const invite = pendingIncoming;
        if (invite == null) {
            return;
        }
        try {
            const ok =
                lobbyChannel != null
                    ? lobbyChannel.trigger("client-duel-decline", {
                          inviteId: invite.inviteId,
                      })
                    : false;
            if (ok === false) {
                console.warn("invite decline trigger not delivered");
                alert_data = {
                    title: "Error",
                    msg: "Could not decline the invite. Check your connection and try again.",
                    type: "error",
                    timeout: 0,
                };
                return;
            }
        } catch (err) {
            console.error("invite decline trigger failed", err);
            return;
        }
        pendingIncoming = null;
        forceHideStartButton = false;
    }

    function acceptIncoming() {
        const invite = pendingIncoming;
        if (invite == null) {
            return;
        }
        let ok = false;
        try {
            ok =
                lobbyChannel != null
                    ? lobbyChannel.trigger("client-duel-accept", {
                          inviteId: invite.inviteId,
                          gameId: invite.gameId,
                      })
                    : false;
        } catch (err) {
            console.error("duel accept trigger failed", err);
        }
        if (ok === false) {
            // joining alone would leave the inviter waiting forever and
            // this side in a started-looking but empty match channel
            console.warn("duel accept trigger not delivered");
            alert_data = {
                title: "Error",
                msg: "Accept could not be sent. Check your connection and try again.",
                type: "error",
                timeout: 0,
            };
            return;
        }
        joinGame(invite);
    }

    function handleLobbyInvite(data: any, metadata: any) {
        try {
            if (myUserId == null) {
                return;
            }
            const invite = parseInvite(data, metadata, myUserId);
            if (invite == null) {
                console.error("ignoring malformed duel invite");
                return;
            }
            if (matchChannel != null || duelStarted) {
                return;
            }
            // the payload name is forgeable; the roster name is not
            const senderName = inviteDisplayName(roster, invite);
            if (pendingOutgoing != null) {
                // simultaneous cross-invite: the smaller inviteId game proceeds
                if (winningInvite(pendingOutgoing, invite) === invite) {
                    pendingOutgoing = null;
                    pendingIncoming = invite;
                    forceHideStartButton = true;
                    alert_data = {
                        title: "Duel invite",
                        msg: `${senderName} invited you — open settings to accept`,
                        type: "info",
                        timeout: 4000,
                    };
                }
                return;
            }
            pendingIncoming = invite;
            forceHideStartButton = true;
            alert_data = {
                title: "Duel invite",
                msg: `${senderName} invited you — open settings to accept`,
                type: "info",
                timeout: 4000,
            };
        } catch (err) {
            console.error("lobby invite handling failed", err);
        }
    }

    function handleLobbyAccept(data: any, metadata: any) {
        try {
            if (pendingOutgoing == null) {
                return;
            }
            if (
                parseInviteReply(
                    data,
                    metadata,
                    pendingOutgoing.inviteId,
                    pendingOutgoing.toUserId
                )
            ) {
                joinGame(pendingOutgoing);
            }
        } catch (err) {
            console.error("lobby accept handling failed", err);
        }
    }

    function handleLobbyDecline(data: any, metadata: any) {
        try {
            if (
                pendingOutgoing != null &&
                parseInviteReply(
                    data,
                    metadata,
                    pendingOutgoing.inviteId,
                    pendingOutgoing.toUserId
                )
            ) {
                const name = roster.find((m) => m.userId === pendingOutgoing?.toUserId)?.name;
                pendingOutgoing = null;
                forceHideStartButton = false;
                alert_data = {
                    title: "Invite declined",
                    msg: name ?? null,
                    type: "info",
                    timeout: 4000,
                };
                return;
            }
            if (
                pendingIncoming != null &&
                parseInviteReply(
                    data,
                    metadata,
                    pendingIncoming.inviteId,
                    pendingIncoming.fromUserId
                )
            ) {
                pendingIncoming = null;
                forceHideStartButton = false;
            }
        } catch (err) {
            console.error("lobby decline handling failed", err);
        }
    }

    function bindLobbyEvents(channel: PusherTypes.PresenceChannel) {
        if (lobbyBindsAttached) {
            return;
        }
        lobbyBindsAttached = true;
        channel.bind("client-duel-invite", (data: any, metadata: any) => {
            handleLobbyInvite(data, metadata);
        });
        channel.bind("client-duel-accept", (data: any, metadata: any) => {
            handleLobbyAccept(data, metadata);
        });
        channel.bind("client-duel-decline", (data: any, metadata: any) => {
            handleLobbyDecline(data, metadata);
        });
    }

    function bindLobbySubscription(channel: PusherTypes.PresenceChannel) {
        channel.bind("pusher:subscription_error", (status: any) => {
            console.error("lobby subscription error", status);
            duelConnection = "error";
            reconnecting = false;
            alert_data = {
                title: "Error",
                msg: "Could not join the duel lobby. Please try reconnecting.",
                type: "error",
                timeout: 0,
            };
        });
        channel.bind("pusher:subscription_succeeded", () => {
            try {
                duelConnection = "ready";
                reconnecting = false;
                roster = rosterFromSnapshot(presenceMembers(channel));
                if (
                    alert_data.title === "Reconnecting" ||
                    alert_data.title === "Connection lost"
                ) {
                    resetAlert();
                }
                bindLobbyEvents(channel);
                reconcileInputLock();
            } catch (err) {
                console.error("lobby subscription handling failed", err);
            }
        });
        channel.bind("pusher:member_added", (member: any) => {
            try {
                if (member?.id) {
                    roster = upsertMember(roster, {
                        userId: String(member.id),
                        name:
                            typeof member.info?.name === "string"
                                ? member.info.name
                                : String(member.id),
                    });
                }
            } catch (err) {
                console.error("lobby member_added handling failed", err);
            }
        });
        channel.bind("pusher:member_removed", (member: any) => {
            try {
                if (member?.id) {
                    roster = removeMember(roster, String(member.id));
                }
            } catch (err) {
                console.error("lobby member_removed handling failed", err);
            }
        });
    }

    function handleConnectionState(previous: string, current: string) {
        try {
            if (intentionalDisconnect) {
                return;
            }
            const decision = connectionDecision(previous, current);
            // connection banners must never overwrite a terminal result
            const terminalValue = simonService.getSnapshot().value;
            const terminal =
                terminalValue === States.Win || terminalValue === States.Fail;
            if (decision === "ok") {
                reconnecting = false;
                clearGraceTimer();
                if (duelConnection === "error") {
                    duelConnection = "connecting";
                }
                if (
                    alert_data.title === "Reconnecting" ||
                    alert_data.title === "Connection lost"
                ) {
                    resetAlert();
                }
                reconcileInputLock();
                return;
            }
            if (decision === "reconnecting") {
                reconnecting = true;
                if (matchChannel != null) {
                    disabled = true;
                }
                if (!terminal) {
                    alert_data = {
                        title: "Reconnecting",
                        msg: "Connection dropped — trying to reconnect",
                        type: "info",
                        timeout: 0,
                    };
                }
                armGraceTimer();
                return;
            }
            if (decision === "lost") {
                reconnecting = false;
                duelConnection = "error";
                if (matchChannel != null) {
                    disabled = true;
                }
                if (!terminal) {
                    alert_data = {
                        title: "Connection lost",
                        msg: "Press Connect to retry.",
                        type: "error",
                        timeout: 0,
                    };
                }
                armGraceTimer();
            }
        } catch (err) {
            console.error("connection state handling failed", err);
        }
    }

    function disconnectDuelTransport() {
        intentionalDisconnect = true;
        playbackGeneration++;
        clearGraceTimer();
        clearPendingMatchTimer();
        expectedOpponentUserId = null;
        opponentSeenInMatch = false;
        duelEnded = true;
        duelStarted = false;
        try {
            pusher?.disconnect();
        } catch (err) {
            console.error("pusher disconnect failed", err);
        }
        pusher = null;
        lobbyChannel = null;
        matchChannel = null;
        lobbyBindsAttached = false;
        matchBindsAttached = false;
        roster = [];
        pendingOutgoing = null;
        pendingIncoming = null;
        inviteAmbiguous = [];
        inviteError = null;
        opponentUserId = null;
        opponentName = null;
        myUserId = null;
        duelConnection = "disconnected";
        reconnecting = false;
        forceHideStartButton = false;
    }

    function connect() {
        try {
            if (duelConnection === "connecting" || duelConnection === "ready") {
                return;
            }
            if (pusher != null) {
                disconnectDuelTransport();
            }
            const username =
                input_username.trim() === "" ? "player" : input_username.trim();
            input_username = username;
            myName = username;
            myUserId = newConnectionId();
            intentionalDisconnect = false;
            duelEnded = true;
            duelStarted = false;
            roster = [];
            pendingOutgoing = null;
            pendingIncoming = null;
            inviteAmbiguous = [];
            inviteError = null;
            duelConnection = "connecting";
            reconnecting = false;
            alert_data = {
                title: "Connecting",
                msg: null,
                type: "info",
                timeout: 4000,
            };
            pusher = new Pusher(data.APP_KEY, {
                cluster: data.APP_CLUSTER,
                channelAuthorization: {
                    endpoint: "/api/pusher/auth",
                    params: { username: username, user_id: myUserId },
                    transport: "ajax",
                },
            });
            pusher.connection.bind("state_change", (states: any) => {
                handleConnectionState(states.previous, states.current);
            });
            lobbyChannel = pusher.subscribe(
                "presence-duel-lobby"
            ) as PusherTypes.PresenceChannel;
            bindLobbySubscription(lobbyChannel);
        } catch (err) {
            console.error("connect failed", err);
            duelConnection = "error";
            alert_data = {
                title: "Error",
                msg: "Could not connect. Please try again.",
                type: "error",
                timeout: 0,
            };
        }
    }

    let onMountDone = $state(false);
    onMount(async () => {
        console.log("import meta env MODE", import.meta.env.MODE);

        window.addEventListener("pagehide", () => {
            intentionalDisconnect = true;
            try {
                pusher?.disconnect();
            } catch (err) {
                console.error("pagehide disconnect failed", err);
            }
        });
        window.addEventListener("pageshow", (event: PageTransitionEvent) => {
            if (event.persisted) {
                location.reload();
            }
        });

        // onMount audioContext
        initAudioContext = () => {
            if (!audioContextInited) {
                const AudioContext =
                    window.AudioContext || (window as any).webkitAudioContext;
                const audioCtx = new AudioContext();
                console.log(audioCtx);

                // create Oscillator and gain node
                oscillator = audioCtx.createOscillator();
                gainNode = audioCtx.createGain();

                // connect oscillator to gain node to speakers
                oscillator.connect(gainNode);
                gainNode.connect(audioCtx.destination);
                oscillator.start(0);

                oscillator.frequency.value = 420;
                gainNode.gain.value = 0;
                oscillator.detune.value = 0;

                oscillator.onended = function () {
                    console.log("Your tone has now stopped playing!");
                };

                audioContextInited = true;
            }
        };
        onMountDone = true;
    });

    async function playSequence(
        sequence: string[],
        generation: number = playbackGeneration
    ) {
        for (const color of sequence) {
            // an Abort/teardown bumps the generation: stop flashing the
            // old sequence instead of playing over the reset board
            if (generation !== playbackGeneration) {
                return;
            }
            await lightPad(color);
        }
    }

    let userInputDisabledCount = 0;

    // The one place that hands input back: only a state expecting a
    // local click, with no playback wrapper holding the lock, and —
    // in duel mode — a ready, subscribed, non-reconnecting connection.
    // Every recovery path (socket ok, playback end, resubscription)
    // funnels through here so none of them can strand or prematurely
    // unlock the pads on its own. Solo has no connection to wait for.
    function reconcileInputLock() {
        try {
            const snap = simonService.getSnapshot();
            const expectsInput =
                snap.value === States.WaitingForExtension ||
                (snap.value === States.WaitingForUser && userInputDisabledCount === 0);
            if (!expectsInput) {
                return;
            }
            if (snap.context.mode === SimonModes.Duel) {
                const matchReady =
                    matchChannel == null ||
                    (matchChannel as PusherTypes.PresenceChannel).subscribed;
                if (duelConnection !== "ready" || reconnecting || !matchReady) {
                    return;
                }
                // a seen opponent who is currently absent (grace re-arm
                // window) must also hold the lock: clicks would relay
                // into an empty match channel and silently desync
                if (
                    matchChannel != null &&
                    expectedOpponentUserId != null &&
                    (duelStarted || opponentSeenInMatch) &&
                    !presenceMembers(matchChannel).some(
                        (m) => m.userId === expectedOpponentUserId
                    )
                ) {
                    return;
                }
            }
            disabled = false;
        } catch (err) {
            console.error("reconcileInputLock failed", err);
        }
    }

    async function withUserInputDisabled(func: () => void) {
        disabled = true;
        userInputDisabledCount++;
        // startGame fires this around the Start send, which synchronously
        // triggers the playback's own wrapper: only the last wrapper to
        // finish may re-enable input, or its reset clobbers the playback's
        try {
            // the `await` is load-bearing: a bare `return func()` runs the
            // finally before func completes — wrong
            return await func();
        } finally {
            if (--userInputDisabledCount === 0) {
                reconcileInputLock();
            }
        }
    }

    let forceHideStartButton = $state(false);
    async function startGame() {
        alert_data = {
            title: null,
            msg: null,
            type: "info",
            timeout: 4000,
        };
        if (!audioContextInited) {
            initAudioContext();
        }

        if (simonContext.mode === SimonModes.Solo) {
            withUserInputDisabled(async () => {
                simonSend({ type: Events.Start });
            });
        } else if (simonContext.mode === SimonModes.Duel) {
            // no optimistic Start and no automatic pairing: a duel begins
            // only when an invite is accepted and both presence members
            // are in the match channel (see maybeStartDuel)
            if (duelConnection === "disconnected" || duelConnection === "error") {
                connect();
            }
            if (duelConnection === "ready") {
                alert_data = {
                    title: "Duel",
                    msg:
                        matchChannel != null
                            ? "Match in progress."
                            : "Invite an opponent from settings.",
                    type: "info",
                    timeout: 4000,
                };
                hidden1 = false;
            } else if (duelConnection === "connecting") {
                alert_data = {
                    title: "Connecting",
                    msg: "Joining the duel lobby…",
                    type: "info",
                    timeout: 4000,
                };
            }
        }
    }

    async function repeat() {
        const generation = playbackGeneration;
        withUserInputDisabled(async () => {
            await sleep(show_press_gap);
            await playSequence(simonContext.sequence, generation);
        });
    }

    function playNote(frequency: number, volume: number) {
        if (oscillator && gainNode) {
            oscillator.frequency.value = frequency;
            gainNode.gain.value = volume;
        }
    }

    function stopNote() {
        if (gainNode) {
            gainNode.gain.value = 0;
        }
    }

    async function lightPad(color: string) {
        if (is_sound_hints) {
            playNote(notes[simonContext.opts.indexOf(color)], 0.4);
        }
        colorActive = color;
        await sleep(show_press_duration);
        colorActive = "";
        stopNote();
        await sleep(show_press_gap);
    }

    async function waitNote(note: number | null) {
        if (note != null) {
            playNote(note, 0.4);
        }
        await sleep(200);
        stopNote();
    }

    async function onWin() {
        if (is_SFX) {
            let tune = [0, 1, 2, 3, 1, 3, 0, 0].map((i) => notes[i]);
            for (const note of tune) {
                await waitNote(note);
            }
        }
    }

    async function onFail() {
        if (is_SFX) {
            let tune = [3, 3, 2, 1, 1, null, 3, 3, 2, 1, 1, 1, 1].map((i) =>
                i === null ? null : notes[i]
            );
            for (const note of tune) {
                await waitNote(note);
            }
        }
    }

    type Daily = "daily5" | "daily10";
    let isDaily = $state<Daily | null>(null);
    async function setGameMode(mode: SimonModes | Daily) {
        isDaily = null;
        switch (mode) {
            case SimonModes.Solo:
                forceHideStartButton = false;
                disconnectDuelTransport();
                simonSend({ type: Events.SetMode, mode: SimonModes.Solo });
                simonSend({ type: Events.SetSequence, sequence: [] });
                break;
            case SimonModes.Duel:
                simonSend({ type: Events.SetMode, mode: SimonModes.Duel });
                simonSend({ type: Events.SetSequence, sequence: [] });
                step = 1;
                simonSend({ type: Events.SetStep, step: step });
                break;
            case "daily5":
            case "daily10":
                console.debug("daily");
                await setGameMode(SimonModes.Solo);
                isDaily = mode;
                const size = parseInt(mode.substring("daily".length));
                simonSend({
                    type: Events.SetSequence,
                    sequence: await fetchDailySequence(size),
                });
                break;
        }
    }

    async function fetchDailySequence(size: number) {
        let body = { opts: simonContext.opts, size: size };
        let sequence: string[] = await fetch("/api/daily", {
            method: "POST",
            body: JSON.stringify(body),
        })
            .then((response) => {
                if (!response.ok) {
                    throw new Error("Network response was not OK");
                }
                return response.json();
            })
            .then((data) => {
                if (data.warnings && data.warnings.length > 0) {
                    console.warn({
                        fetch: { sent: body, warn: data.warnings },
                    });
                }
                console.log({ fetch: { sent: body, got: data } });
                return data.sequence;
            });
        return sequence;
    }

    // SVG sector board geometry, derived in a 200x200 viewBox centred
    // at (100, 100): each pad fills its quadrant between inner
    // radius 50 and outer radius 98, bounded not by radial lines but
    // by the straight lines 2.15 units either side of the quadrant
    // axes (x = +/-2.15, y = +/-2.15 relative to centre), so the
    // cross gap is a constant 4.3 units wide from centre to rim
    // instead of narrowing toward the middle. Arc endpoints sit
    // where those lines meet the radii: sqrt(98^2 - 2.15^2) = 97.98
    // and sqrt(50^2 - 2.15^2) = 49.95. The inner radius matches the
    // centre disc edge (the disc is 50% of the device across), so
    // idle rendering is unchanged — the smaller inner arc was
    // hidden under the opaque disc anyway — while a popping sector's
    // inner arc emerges from behind the disc and the motion reads
    // as rigid. Quadrant assignment matches the old rotated pads:
    // red top-left, green top-right, yellow bottom-left, blue
    // bottom-right. The active pop moves 9 user units along the
    // quadrant bisector (dx/dy below), so the displacement scales
    // with the board.
    const sectorPaths: Record<string, string> = {
        red: "M 2.02 97.85 A 98 98 0 0 1 97.85 2.02 L 97.85 50.05 A 50 50 0 0 0 50.05 97.85 Z",
        green: "M 102.15 2.02 A 98 98 0 0 1 197.98 97.85 L 149.95 97.85 A 50 50 0 0 0 102.15 50.05 Z",
        yellow: "M 97.85 197.98 A 98 98 0 0 1 2.02 102.15 L 50.05 102.15 A 50 50 0 0 0 97.85 149.95 Z",
        blue: "M 197.98 102.15 A 98 98 0 0 1 102.15 197.98 L 102.15 149.95 A 50 50 0 0 0 149.95 102.15 Z",
    };
    const sectorPops: Record<string, [number, number]> = {
        red: [-6.36, -6.36],
        green: [6.36, -6.36],
        yellow: [-6.36, 6.36],
        blue: [6.36, 6.36],
    };

    async function handlePad(color: string) {
        if (disabled) return;
        // lock synchronously before the await: a fast second click must
        // not pass the guard during lightPad and double-inject a click
        disabled = true;
        await lightPad(color);
        // relay local clicks only, from the input path; remote clicks
        // arrive on the match channel and must never echo back out
        const before = simonService.getSnapshot();
        if (
            before.context.mode === SimonModes.Duel &&
            matchChannel != null &&
            (before.value === States.WaitingForUser ||
                before.value === States.WaitingForExtension)
        ) {
            let delivered = true;
            if (reconnecting) {
                delivered = false;
            } else {
                try {
                    delivered =
                        matchChannel.trigger("client-ioclicked", { opt: color }) !== false;
                } catch (err) {
                    console.error("duel click trigger failed", err);
                    delivered = false;
                }
            }
            if (!delivered) {
                // applying the click locally anyway would desync the two
                // machines silently; a lost delivery ends the duel instead
                console.error("duel click not delivered — ending duel");
                endDuel("connection-lost");
                return;
            }
        }
        simonSend({ type: Events.Click, opt: color });
        const after = simonService.getSnapshot();
        if (
            after.value === States.WaitingForExtension ||
            (after.value === States.WaitingForUser &&
                after.context.currentSequence.length > 0)
        ) {
            // the next local click is expected right away (extension click,
            // or continuing a repeat); playback-owned states keep the lock
            disabled = false;
        }
    }

    function handlePadKeydown(event: KeyboardEvent, color: string) {
        if (disabled) return;
        if (event.key === "Enter") {
            // some engines synthesize a click for role=button on
            // Enter keydown; preventDefault stops a double-fire
            event.preventDefault();
            void handlePad(color);
        } else if (event.key === " " && !event.repeat) {
            // space would otherwise scroll the page; buttons
            // activate on keydown for Enter, handled here for both
            event.preventDefault();
            void handlePad(color);
        }
    }

    const border_color = "#c4bebb";
    const optProps = {
        red: {
            color: "#E52521",
            active: "#ff462b",
        },
        green: {
            color: "#43B047",
            active: "#00f36f",
        },
        yellow: {
            color: "#FBD000",
            active: "#ffe41e",
        },
        blue: {
            color: "#049CD8",
            active: "#00a4fb",
        },
    };

    import SettingsButton from "../lib/SettingsButton.svelte";

    // settings drawer
    // flowbite drawer
    // https://flowbite-svelte.com/components/drawer
    import { Drawer, CloseButton } from "flowbite-svelte";
    import { sineIn } from "svelte/easing";
    import CircleProgressBar from "#lib/CircleProgressBar.svelte";
    import { scale } from "svelte/transition";
    import Alert from "#lib/Alert.svelte";
    import LiorKBar from "#lib/LiorKBar.svelte";
    import Toggle from "#lib/Toggle.svelte";

    let hidden1 = $state(true);
    let transitionParamsTop = {
        y: -320,
        duration: 200,
        easing: sineIn,
    };
    let progress = $derived(
        simonContext.currentSequence.length /
        (simonContext.sequence.length +
            (simonContext.mode === SimonModes.Duel ? 1 : 0))
    );
    let progress_ring_color = $derived(
        simonContext.sequence.length === simonContext.currentSequence.length
            ? "black"
            : "#6b605c"
    );

    let alert_data = $state({
        title: null as string | null,
        msg: null as string | null,
        type: "info" as "info" | "warning" | "error",
        timeout: 4000,
    });
    function nullOrEmpty(x: string | null): boolean {
        return x === null || x.length === 0;
    }
    let alert_hidden = $derived(
        nullOrEmpty(alert_data.title) && nullOrEmpty(alert_data.msg)
    );
    function resetAlert() {
        alert_data = {
            title: null,
            msg: null,
            type: "info",
            timeout: 4000,
        };
    }

    let is_SFX = $state(true);
    let is_sound_hints = $state(true);
    let is_mute = $state(false);
    $effect(() => {
        if (is_mute) {
            is_SFX = false;
            is_sound_hints = false;
        }
    });
</script>

<svelte:head>
    <title>Simons by Lior Kovalio</title>
    <meta
        name="description"
        content="Simons is a twist on the classic Simon game, for 2 players, where each one sets the next step for the other"
    />
</svelte:head>

<!-- https://codesandbox.io/s/nmdi4 -->

<Drawer
    transitionType="fly"
    transitionParams={transitionParamsTop}
    bind:hidden={hidden1}
    id="sidebar1"
    placement="top"
    width="w-full"
    class="max-h-dvh"
>
    <div class="flex items-center">
        <CloseButton
            on:click={() => (hidden1 = true)}
            class="mb-4 dark:text-white p-3 focus:ring-device-color1 focus-visible:ring-4 focus-visible:ring-device-color1 focus-visible:ring-offset-2 focus-visible:outline-none"
        />
    </div>
    {#if simonContext.mode === SimonModes.Duel}
        <section
            id="duel-lobby"
            aria-labelledby="duel-lobby-heading"
            class="w-full max-w-xs mx-auto mb-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl p-4 shadow-sm text-left"
        >
            <h2
                id="duel-lobby-heading"
                class="text-base font-semibold text-gray-900 dark:text-white"
            >
                Duel lobby
            </h2>
            <div class="mt-3">
                <label
                    for="duel-display-name"
                    class="block text-sm font-medium text-gray-700 dark:text-gray-300"
                    >Your name</label
                >
                <input
                    id="duel-display-name"
                    type="text"
                    bind:value={input_username}
                    placeholder="username:"
                    maxlength="64"
                    disabled={!is_game_off ||
                        duelConnection === "connecting" ||
                        duelConnection === "ready"}
                    class="mt-1 w-full min-h-11 px-3 py-2.5 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 focus:border-device-color1 focus-visible:ring-4 focus-visible:ring-offset-2 focus-visible:ring-device-color1 focus-visible:outline-none disabled:opacity-50 disabled:cursor-not-allowed"
                />
                <SettingsButton
                    btnClass="mt-2 w-full min-h-11"
                    on:click={() => {
                        connect();
                    }}
                    disabled={!is_game_off ||
                        duelConnection === "connecting" ||
                        duelConnection === "ready"}
                >
                    {duelConnection === "ready"
                        ? "Connected"
                        : duelConnection === "connecting"
                          ? "Connecting…"
                          : duelConnection === "error"
                            ? "Reconnect"
                            : "Connect"}
                </SettingsButton>
                <p
                    aria-live="polite"
                    class="mt-2 flex items-center text-sm {reconnecting ||
                    duelConnection === 'connecting'
                        ? 'text-amber-700 dark:text-amber-400'
                        : duelConnection === 'ready'
                          ? 'text-green-700 dark:text-green-400'
                          : duelConnection === 'error'
                            ? 'text-red-700 dark:text-red-400'
                            : 'text-gray-600 dark:text-gray-400'}"
                >
                    <span
                        aria-hidden="true"
                        class="w-2.5 h-2.5 rounded-full inline-block shrink-0 mr-2 {reconnecting ||
                        duelConnection === 'connecting'
                            ? 'bg-amber-500'
                            : duelConnection === 'ready'
                              ? 'bg-green-500'
                              : duelConnection === 'error'
                                ? 'bg-red-500'
                                : 'bg-gray-400'}"
                    ></span>
                    <span class="min-w-0 [overflow-wrap:anywhere]"
                        >{reconnecting
                            ? "Reconnecting…"
                            : duelConnection === "connecting"
                              ? "Connecting…"
                              : duelConnection === "ready"
                                ? `Connected as ${myName}`
                                : duelConnection === "error"
                                  ? "Connection error. Press Reconnect."
                                  : "Not connected"}</span
                    >
                </p>
            </div>
            <div class="mt-4">
                <h3
                    id="duel-roster-heading"
                    class="text-sm font-semibold text-gray-900 dark:text-white"
                >
                    Online players
                </h3>
                <ul aria-labelledby="duel-roster-heading" class="mt-2 space-y-2">
                    {#each roster as member (member.userId)}
                        {@const isSelf = member.userId === myUserId}
                        {@const duplicate =
                            roster.filter((m) => m.name === member.name).length > 1}
                        <li>
                            {#if isSelf}
                                <div
                                    class="w-full flex items-center justify-between gap-2 px-3 py-2.5 min-h-11 text-sm rounded-lg border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700/60 text-gray-900 dark:text-gray-200"
                                >
                                    <span class="truncate">
                                        {member.name}{#if duplicate}<span
                                                class="text-gray-500 dark:text-gray-400"
                                                >·{member.userId.slice(-4)}</span
                                            >{/if}
                                    </span>
                                    <span
                                        class="shrink-0 text-gray-500 dark:text-gray-400"
                                        >(You)</span
                                    >
                                </div>
                            {:else}
                                <button
                                    type="button"
                                    aria-label={duplicate
                                        ? `Invite ${member.name} ${member.userId.slice(-4)}`
                                        : `Invite ${member.name}`}
                                    disabled={!is_game_off ||
                                        pendingOutgoing != null ||
                                        duelConnection !== "ready"}
                                    on:click={() => sendInvite(member)}
                                    class="w-full flex items-center justify-between gap-2 px-3 py-2.5 min-h-11 text-sm rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 focus-visible:ring-4 focus-visible:ring-offset-2 focus-visible:ring-device-color1 focus-visible:outline-none disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    <span class="truncate text-left">
                                        {member.name}{#if duplicate}<span
                                                class="text-gray-500 dark:text-gray-400"
                                                >·{member.userId.slice(-4)}</span
                                            >{/if}
                                    </span>
                                    <span
                                        aria-hidden="true"
                                        class="shrink-0 text-gray-500 dark:text-gray-400"
                                        >Invite</span
                                    >
                                </button>
                            {/if}
                        </li>
                    {/each}
                </ul>
                {#if duelConnection === "ready" &&
                    roster.every((m) => m.userId === myUserId)}
                    <p class="mt-2 text-sm text-gray-500 dark:text-gray-400">
                        No opponents online
                    </p>
                {/if}
            </div>
            {#if duelConnection === "ready"}
                <div class="mt-4">
                    <label
                        for="duel-invite-target"
                        class="block text-sm font-medium text-gray-700 dark:text-gray-300"
                        >Invite opponent</label
                    >
                    <input
                        id="duel-invite-target"
                        type="text"
                        bind:value={inviteTargetName}
                        placeholder="opponent name:"
                        disabled={!is_game_off || pendingOutgoing != null}
                        class="mt-1 w-full min-h-11 px-3 py-2.5 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 focus:border-device-color1 focus-visible:ring-4 focus-visible:ring-offset-2 focus-visible:ring-device-color1 focus-visible:outline-none disabled:opacity-50 disabled:cursor-not-allowed"
                    />
                    <SettingsButton
                        btnClass="mt-2 w-full min-h-11"
                        on:click={() => {
                            inviteByName();
                        }}
                        disabled={!is_game_off || pendingOutgoing != null}
                    >
                        Invite
                    </SettingsButton>
                    {#if inviteError != null}
                        <p
                            data-testid="duel-invite-error"
                            role="alert"
                            aria-live="assertive"
                            class="mt-2 text-sm text-red-700 dark:text-red-400"
                        >
                            {inviteError}
                        </p>
                    {/if}
                    {#if inviteAmbiguous.length > 0}
                        <p
                            aria-live="polite"
                            class="mt-3 text-sm text-gray-700 dark:text-gray-300"
                        >
                            Multiple players with that name — choose one:
                        </p>
                        <div class="mt-2 space-y-2">
                            {#each inviteAmbiguous as member (member.userId)}
                                <button
                                    type="button"
                                    disabled={!is_game_off ||
                                        pendingOutgoing != null ||
                                        duelConnection !== "ready"}
                                    on:click={() => sendInvite(member)}
                                    class="w-full flex items-center justify-between gap-2 px-3 py-2.5 min-h-11 text-sm rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 focus-visible:ring-4 focus-visible:ring-offset-2 focus-visible:ring-device-color1 focus-visible:outline-none disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    <span class="truncate"
                                        >{member.name}·{member.userId.slice(-4)}</span
                                    >
                                </button>
                            {/each}
                        </div>
                    {/if}
                </div>
            {/if}
            {#if pendingOutgoing != null}
                <div
                    class="mt-4 rounded-lg border border-amber-300 dark:border-gray-600 bg-amber-50 dark:bg-gray-900/30 p-3"
                >
                    <p
                        aria-live="polite"
                        class="text-sm text-amber-800 dark:text-amber-300"
                    >
                        Waiting for {roster.find(
                            (m) => m.userId === pendingOutgoing?.toUserId
                        )?.name ?? "opponent"} to accept…
                    </p>
                    <SettingsButton
                        btnClass="mt-2 w-full min-h-11"
                        on:click={() => {
                            cancelOutgoing();
                        }}
                    >
                        Cancel invite
                    </SettingsButton>
                </div>
            {/if}
            {#if pendingIncoming != null}
                <div
                    class="mt-4 rounded-lg border border-amber-300 dark:border-gray-600 bg-amber-50 dark:bg-gray-900/30 p-3"
                >
                    <p
                        aria-live="polite"
                        class="text-sm text-amber-800 dark:text-amber-300"
                    >
                        {inviteDisplayName(roster, pendingIncoming)} invited you to a
                        duel
                    </p>
                    <SettingsButton
                        btnClass="mt-2 w-full min-h-11"
                        on:click={() => {
                            acceptIncoming();
                        }}
                    >
                        Accept invite
                    </SettingsButton>
                    <SettingsButton
                        btnClass="mt-2 w-full min-h-11"
                        on:click={() => {
                            declineIncoming();
                        }}
                    >
                        Decline invite
                    </SettingsButton>
                </div>
            {/if}
        </section>
    {/if}
    <div class="flex flex-col items-center space-y-1">
        <div class="flex flex-row flex-wrap justify-center gap-1" id="gameModeSelector">
            <SettingsButton
                btnClass={isDaily === null &&
                simonContext.mode === SimonModes.Solo
                    ? "selectedGameMode min-h-11"
                    : "baseGameMode min-h-11"}
                on:click={() => setGameMode(SimonModes.Solo)}
                disabled={!(simonState === States.Off || simonState === States.Fail || simonState === States.Win)}
            >
                Regular
            </SettingsButton>
            <SettingsButton
                btnClass={isDaily === "daily5"
                    ? "selectedGameMode min-h-11"
                    : "baseGameMode min-h-11"}
                on:click={() => setGameMode("daily5")}
                disabled={!(simonState === States.Off || simonState === States.Fail || simonState === States.Win)}
            >
                Daily 5
            </SettingsButton>
            <SettingsButton
                btnClass={isDaily === "daily10"
                    ? "selectedGameMode min-h-11"
                    : "baseGameMode min-h-11"}
                on:click={() => setGameMode("daily10")}
                disabled={!(simonState === States.Off || simonState === States.Fail || simonState === States.Win)}
            >
                Daily 10
            </SettingsButton>
            <SettingsButton
                btnClass={isDaily === null &&
                simonContext.mode === SimonModes.Duel
                    ? "selectedGameMode min-h-11"
                    : "baseGameMode min-h-11"}
                on:click={() => setGameMode(SimonModes.Duel)}
                disabled={!(simonState === States.Off || simonState === States.Fail || simonState === States.Win)}
            >
                Duel
            </SettingsButton>
        </div>

        <div id="settings_col" class="grid gap-y-1">
            {#if simonContext.mode === SimonModes.Solo}
                <p>
                    <label for="settingsStepSize">Step</label>
                    <input
                        id="settingsStepSize"
                        type="number"
                        placeholder="step:"
                        min={STEP_MIN}
                        max={STEP_MAX}
                        bind:value={step}
                        style:width="5rem"
                        class="text-sm rounded-lg focus:ring-device-color1 focus:border-device-color1"
                    />
                </p>
            {/if}
            <Toggle text="SFX" bind:checked={is_SFX} disabled={is_mute} />
            <Toggle
                text="Sound Hint"
                bind:checked={is_sound_hints}
                disabled={is_mute}
            />
            <Toggle text="Mute" bind:checked={is_mute} disabled={false} />
        </div>

        <SettingsButton
            btnClass="min-h-11"
            on:click={() => {
                hidden1 = true;
                repeat();
            }}
            disabled={disabled ||
                !(
                    (simonState === States.WaitingForUser &&
                        simonContext.currentSequence.length === 0) ||
                    simonState === States.Fail ||
                    simonState === States.Win
                )}
        >
            Repeat
        </SettingsButton>
    </div>
</Drawer>

<Alert
    title={alert_data.title}
    msg={alert_data.msg}
    type={alert_data.type}
    timeout={alert_data.timeout}
    bind:hidden={alert_hidden}
    on:click={resetAlert}
    on:hide={resetAlert}
/>

<div class="layout">
<header class="flex flex-col items-center my-6">
    <span class="relative inline-flex">
        <SettingsButton
            ariaLabel={pendingIncoming != null
                ? "Settings, duel invite pending"
                : "Settings"}
            on:click={() => (hidden1 = false)}
        >
        <svg
            xmlns="http://www.w3.org/2000/svg"
            height="28"
            viewBox="4 4 24 24"
            width="28"
            class="game-icon"
            data-testid="icon-settings"
        >
            <path
                fill="white"
                d="M25.52 17.2534C25.5733 16.8534 25.6 16.44 25.6 16C25.6 15.5734 25.5733 15.1467 25.5067 14.7467L28.2133 12.64C28.4533 12.4534 28.52 12.0934 28.3733 11.8267L25.8133 7.40004C25.6533 7.10671 25.32 7.01338 25.0267 7.10671L21.84 8.38671C21.1733 7.88004 20.4667 7.45338 19.68 7.13338L19.2 3.74671C19.1467 3.42671 18.88 3.20004 18.56 3.20004H13.44C13.12 3.20004 12.8666 3.42671 12.8133 3.74671L12.3333 7.13338C11.5467 7.45338 10.8267 7.89338 10.1733 8.38671L6.98665 7.10671C6.69332 7.00004 6.35998 7.10671 6.19998 7.40004L3.65332 11.8267C3.49332 12.1067 3.54665 12.4534 3.81332 12.64L6.51998 14.7467C6.45332 15.1467 6.39998 15.5867 6.39998 16C6.39998 16.4134 6.42665 16.8534 6.49332 17.2534L3.78665 19.36C3.54665 19.5467 3.47998 19.9067 3.62665 20.1734L6.18665 24.6C6.34665 24.8934 6.67998 24.9867 6.97332 24.8934L10.16 23.6134C10.8267 24.12 11.5333 24.5467 12.32 24.8667L12.8 28.2534C12.8667 28.5734 13.12 28.8 13.44 28.8H18.56C18.88 28.8 19.1467 28.5734 19.1867 28.2534L19.6667 24.8667C20.4533 24.5467 21.1733 24.12 21.8267 23.6134L25.0133 24.8934C25.3067 25 25.64 24.8934 25.8 24.6L28.36 20.1734C28.52 19.88 28.4533 19.5467 28.2 19.36L25.52 17.2534ZM16 20.8C13.36 20.8 11.2 18.64 11.2 16C11.2 13.36 13.36 11.2 16 11.2C18.64 11.2 20.8 13.36 20.8 16C20.8 18.64 18.64 20.8 16 20.8Z"
            />
        </svg>
        </SettingsButton>
        {#if pendingIncoming != null && hidden1}
            <span
                aria-hidden="true"
                class="pointer-events-none absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-device-color1 ring-2 ring-white dark:ring-gray-900"
            ></span>
        {/if}
    </span>
    {#if !import.meta.env.PROD}
        <pre
            data-testid="machine-state"
            data-state={simonState}
            data-connection={duelConnection}
        >
simonState: {simonState}
mode: {simonContext.mode}
sequence: {simonContext.sequence}
current: {simonContext.currentSequence}</pre>
    {/if}
</header>

<section
    class="board-section"
    style:--borders-color={border_color}
    class:my-6={!import.meta.env.PROD}
>
    <div
        id="circle"
        class="circle"
        style:display="block"
    >
        {#if onMountDone}
            <svg class="board" viewBox="0 0 200 200">
                <circle cx="100" cy="100" r="98" fill="var(--borders-color)" />
                {#each simonContext.opts as color}
                    {@const { color: fgcolor, active: activecolor } =
                        optProps[color as keyof typeof optProps]}
                    {@const pop = sectorPops[color]}
                    <path
                        d={sectorPaths[color]}
                        class="pad"
                        class:active={colorActive === color || allActive}
                        style="--idle:{fgcolor}; --active-color:{activecolor}; --dx:{pop[0]}; --dy:{pop[1]}"
                        role="button"
                        aria-label="Arc Button {fgcolor}"
                        aria-disabled={disabled}
                        tabindex={disabled ? -1 : 0}
                        on:click={() => handlePad(color)}
                        on:keydown={(event) => handlePadKeydown(event, color)}
                    />
                {/each}
            </svg>
        {/if}

        <div class="center">
            <div class="transition-container">
                {#if !forceHideStartButton && is_game_off}
                    <button
                        class="start"
                        on:click={startGame}
                        transition:scale>Simon</button
                    >
                {:else}
                    <div transition:scale>
                        <CircleProgressBar
                            color="var(--device-color1)"
                            ringcolor={progress_ring_color}
                            width="calc(var(--pad_size) / 2)"
                            bind:progress
                        />
                    </div>
                {/if}
            </div>
        </div>
    </div>
</section>
<footer>
    <LiorKBar />
</footer>
</div>

<style>
    :global(:root) {
        --device-color1: #9a2257;
    }

    * {
        box-sizing: border-box;
        user-select: none;
    }

    #gameModeSelector > :global(:first-child) {
        border-radius: 0.5rem 0 0 0.5rem;
    }

    #gameModeSelector > :global(:not(:first-child):not(:last-child)) {
        border-radius: 0;
    }

    /* unselected modes stay fully opaque: white surface with brand text
     * and a 1px inner edge reads ~7.7:1 where the old 50% fade read
     * ~2.6:1; inset shadow draws the edge without shifting layout */
    :global(button.baseGameMode) {
        background-color: white;
        color: var(--device-color1);
        box-shadow: inset 0 0 0 1px var(--device-color1);
    }
    /* out-specifies hover:bg-device-color1/[.7] so the white surface
     * only warms up instead of flooding with brand color */
    :global(button.baseGameMode:hover) {
        background-color: rgba(154, 34, 87, 0.1);
        color: var(--device-color1);
    }
    /* selected hover darkens: the stock hover:bg-device-color1/[.7]
     * would render 70% burgundy over the white drawer and lighten the
     * surface under the white label (measured 4.02:1); #701640 keeps
     * white text at 11.18:1 and reads as a press-down state */
    :global(button.selectedGameMode:hover) {
        background-color: #701640;
    }

    /* wrap before squeeze: unshrunk buttons fall to a second row on
     * narrow screens instead of wrapping their own labels */
    #gameModeSelector > :global(*) {
        flex-shrink: 0;
    }

    #gameModeSelector > :global(:last-child) {
        border-radius: 0 0.5rem 0.5rem 0;
    }

    /* full-height flow layout: header / board / footer rows, so the
     * board can never paint over either of the other rows */
    .layout {
        display: grid;
        min-height: 100vh;
        grid-template-rows: auto minmax(0, 1fr) auto;
    }

    /* upgraded below where dvh units parse; a same-block second
     * declaration would be dropped by the CSS minifier */
    @supports (min-height: 100dvh) {
        .layout {
            min-height: 100dvh;
        }
    }

    .board-section {
        /* the middle row is the size container the board scales
         * against; with container-type: size this row's height comes
         * from the grid track, never from the board inside it */
        container-type: size;
        display: grid;
        place-items: center;
        min-height: 0;
    }
    .circle {
        /* board size: 60vmin, capped to the middle row by the
         * @supports-guarded declaration below; the outline is
         * proportional to the board (0.093 x device-size, the old
         * fixed 50px at the 540px desktop size), so the footprint
         * is device-size x 1.186 and the caps divide the row
         * dimensions (100cqw/100cqh) by that factor. The cap is
         * guarded instead of declared twice here because an
         * unguarded second declaration would win the cascade and
         * only fail at computed-value time on engines without
         * container units, where no fallback could then apply */
        --device-size: 60vmin;
        --pad_size: calc(var(--device-size, 60vmin) / 2);
        font-size: 7vmin;
        height: var(--device-size, 60vmin);
        width: var(--device-size, 60vmin);
        outline: calc(var(--device-size, 60vmin) * 0.093) solid
            var(--borders-color);
        background-color: var(--borders-color);
        border-radius: 50%;
        position: relative;
    }

    /* top-level @supports (not nested in the rule above) so parsers
     * without nesting can skip the whole block when container units
     * are unsupported, leaving the base 60vmin declaration in force */
    @supports (width: 1cqw) {
        .circle {
            --device-size: min(
                60vmin,
                calc(100cqw / 1.186),
                calc(100cqh / 1.186)
            );
        }
    }

    /* the SVG board fills the circle exactly (square box, viewBox
     * meets); pad state rides custom properties like the old
     * component's did */
    .board {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        display: block;
        /* the active pop translates sectors past the viewBox edge;
         * let them paint over the outline ring instead of clipping
         * flat at the box edge (no ancestor clips overflow) */
        overflow: visible;
    }

    .pad {
        fill: var(--idle);
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
        transition:
            transform 100ms linear,
            fill 100ms linear;
    }

    .pad.active {
        fill: var(--active-color);
        /* pop along the quadrant bisector, in user units so it
         * scales with the rendered board at every size */
        transform: translate(
            calc(var(--dx) * 1px),
            calc(var(--dy) * 1px)
        );
    }

    /* disabled pads look exactly as they did as buttons (colour
     * unchanged); only input is refused, here and in the handler
     * guard, while aria-disabled carries the state accessibly */
    .pad[aria-disabled="true"] {
        pointer-events: none;
    }

    .pad:focus {
        outline: none;
    }

    /* sector-shaped focus cue; non-scaling-stroke keeps it a
     * constant screen width at every board size */
    .pad:focus-visible {
        stroke: var(--device-color1);
        stroke-width: 3px;
        vector-effect: non-scaling-stroke;
    }

    @media (hover: hover) and (pointer: fine) {
        .pad:hover {
            fill: var(--active-color);
        }
    }

    .start {
        cursor: pointer;
        background-color: var(--device-color1);
        color: white;
        border-radius: 50%;
        width: calc(var(--pad_size) / 2);
        aspect-ratio: 1;
        border: none;
        /* title weight; the label is capped three ways so it stays
         * inside its circle at every board size: 1rem/1.25rem keep
         * the verified sizes, the vmin term scales it down on short
         * or narrow viewports (4.2 not 4.3: at 320-360px wide the
         * wider value lets the label's widest chord overhang the
         * circle by a sub-pixel step), and 0.068 x device-size ties
         * it to the actual circle diameter when the row caps the
         * board below its vmin size, with headroom for wider fonts */
        font-weight: 600;
        font-size: min(1rem, 4.2vmin, calc(var(--device-size, 60vmin) * 0.068));
    }

    @media (min-width: 768px) {
        .start {
            font-size: min(
                1.25rem,
                4vmin,
                calc(var(--device-size, 60vmin) * 0.068)
            );
        }
    }

    .start:focus-visible {
        outline: 3px solid var(--device-color1);
        outline-offset: 2px;
    }

    .center {
        color: white;
        background-color: var(--borders-color);
        content: "";
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        height: 50%;
        width: 50%;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-direction: column;
    }

    /*
        Make items that share space transition well
        https://imfeld.dev/writing/svelte_overlapping_transitions
    */
    .transition-container {
        display: grid;
        grid-template-rows: 1fr;
        grid-template-columns: 1fr;
    }

    .transition-container > * {
        grid-row: 1;
        grid-column: 1;
    }

    footer {
        display: flex;
        justify-content: center;
        /* sits out home indicators and other OS-level insets */
        padding-bottom: env(safe-area-inset-bottom, 0px);
    }
</style>
