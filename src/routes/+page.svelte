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
    import {
        validateClientClick,
        validateClientEvent,
        validatePairedPlayers,
    } from "../lib/clientEvents";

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
                        await withUserInputDisabled(async () => {
                            allActive = true;
                            await sleep(show_press_gap);
                            allActive = false;
                            await sleep(show_press_gap);
                            await playSequence(state.context.sequence);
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
                    if (pusher_private_user_channel != null) {
                        console.log("trigger", "client-ioendgame", {
                            state: state.value,
                            sequence: state.context.sequence,
                            currentSequence: state.context.currentSequence,
                        });
                        pusher_private_user_channel.trigger(
                            "client-ioendgame",
                            {
                                state: state.value,
                                sequence: state.context.sequence,
                                currentSequence: state.context.currentSequence,
                            }
                        );
                    }
                    // a loss raises the persistent error alert; a win keeps
                    // the success styling and auto-hides after 4 seconds
                    alert_data = {
                        title: state.value,
                        msg: null,
                        type: state.value === States.Win ? "info" : "error",
                        timeout: state.value === States.Win ? 4000 : 0,
                    };
                    unsubscribe();
                    unsubscribe_me();

                    if (isDaily != null) {
                        setGameMode(SimonModes.Solo);
                    }
                    forceHideStartButton = false;
                    break;
                default:
                    break;
            }
        });

        const unsubEvent = simonService.on("*", (event: any) => {
            if (!import.meta.env.PROD) {
                console.dir(event);
            }
            switch (event.type) {
                case Events.Click:
                    if (
                        simonContext.mode === SimonModes.Duel &&
                        pusher_private_user_channel != null
                    ) {
                        const e = event as { type: Events.Click; opt: string };
                        if (
                            simonState === States.WaitingForUser ||
                            simonState === States.WaitingForExtension
                        ) {
                            pusher_private_user_channel.trigger(
                                "client-ioclicked",
                                {
                                    opt: e.opt,
                                }
                            );
                        }
                    }
                    break;
            }
        });

        simonService.start();

        return () => {
            unsubTransition.unsubscribe();
            unsubEvent.unsubscribe();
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
    let paired_players = $state<string[]>([]);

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

    // pusher connection vars
    let pusher: Pusher | null = $state(null);
    let pusher_private_user_channel: PusherTypes.Channel | null = $state(null);
    let other_subscriptions = $state<string[]>([]);
    function onPusherSubscriptionError(status: any) {
        console.error(
            "Error",
            "Subscription error occurred. Please restart the app"
        );
        alert_data = {
            title: "Error",
            msg: "Subscription error occurred. Please reload the page",
            type: "error",
            timeout: 4000,
        };
    }

    function maybePair(
        username: string,
        event_name: string,
        data: { players: string[] }
    ): boolean {
        // read the live snapshot: pairing arrives from async callbacks,
        // where the reactive state may be stale
        const currentState = simonService.getSnapshot().value;
        if (
            currentState === States.Off ||
            currentState === States.Fail ||
            currentState === States.Win
        ) {
            forceHideStartButton = false;
            console.log(`got event "${event_name}" with data:`, data);
            if ("players" in data && data.players.length > 1) {
                const myTurn = data.players[0] === username;
                console.log("myTurn?", myTurn);
                disabled = !myTurn;

                paired_players = data.players;
                data.players.forEach((p: string) => {
                    if (p !== username) {
                        console.log(username, "working with", p);
                        alert_data = {
                            title: "Pairing",
                            msg: p,
                            type: "info",
                            timeout: 4000,
                        };
                        setTransportToOther(p, data.players);
                    }
                });

                simonSend({
                    type: Events.Start,
                    myTurn: myTurn,
                });
                return true;
            } else {
                console.error("bad data. missing players");
            }
        } else {
            console.error("not waiting for pairing");
        }
        return false;
    }

    function setTransportToOther(p: string, players: string[]) {
        const channel_name = `private-user-${p}`;
        other_subscriptions = [...other_subscriptions, channel_name];
        const pc = pusher!.subscribe(channel_name);
        pc.bind("pusher:subscription_error", onPusherSubscriptionError);

        pc.bind("pusher:subscription_succeeded", (data: any) => {
            console.log("opponent subscription ok: ", data);
            alert_data = {
                title: "Paired",
                msg: pc.name,
                type: "info",
                timeout: 4000,
            };

            pc.trigger("client-paired", { players: players });

            pc.bind("client-ioclicked", (data: any, metadata: any) => {
                const snap = simonService.getSnapshot();
                const opt = validateClientClick(
                    data,
                    snap.context.opts,
                    metadata,
                    pc.name.startsWith("presence-") ? p : undefined
                );
                if (opt === null) {
                    console.error(`ignoring malformed click from opponent (${p})`);
                    return;
                }
                if (snap.value === States.WaitingForOpponent) {
                    console.log(`opponent (${p}) clicked : "${opt}"`);
                    simonSend({
                        type: Events.Click,
                        opt: opt,
                    });
                } else {
                    console.error(`not expecting opponent (${p}) play`);
                }
            });

            pc.bind("client-ioendgame", (data: any, metadata: any) => {
                if (
                    !validateClientEvent(
                        data,
                        metadata,
                        pc.name.startsWith("presence-") ? p : undefined
                    )
                ) {
                    console.error(`ignoring malformed endgame from opponent (${p})`);
                    return;
                }
                console.log(`opponent (${p}) endgame:`, data);
                unsubscribe();
                unsubscribe_me();
                forceHideStartButton = false;
            });
        });
    }

    let setPusherConnection: () => string | null = () => {
        return null;
    };

    function unsubscribe() {
        other_subscriptions.forEach((name) => pusher?.unsubscribe(name));
        other_subscriptions = [];
        paired_players = [];
    }

    function unsubscribe_me() {
        if (pusher !== null && pusher_private_user_channel !== null) {
            pusher.unsubscribe(pusher_private_user_channel.name);
            pusher_private_user_channel = null;
            is_connected = false;
        }
    }

    function closeConnection() {
        if (pusher != null) {
            unsubscribe();
            pusher.disconnect();
            pusher = null;
        }
    }

    let onMountDone = $state(false);
    onMount(async () => {
        console.log("import meta env MODE", import.meta.env.MODE);

        setPusherConnection = () => {
            const username =
                input_username === "" ? Date.now().toString() : input_username;
            console.log("username is", username);

            if (username) {
                console.log("connecting");
                alert_data = {
                    title: "Connecting",
                    msg: null,
                    type: "info",
                    timeout: 4000,
                };
                // connect to Pusher:
                if (pusher === null) {
                    pusher = new Pusher(data.APP_KEY, {
                        cluster: data.APP_CLUSTER,
                        channelAuthorization: {
                            endpoint: "/api/pusher/auth",
                            params: { username: username },
                            transport: "ajax",
                        },
                    });
                    console.log("pusher created");
                    alert_data = {
                        title: "Connecting",
                        msg: "Found server",
                        type: "info",
                        timeout: 4000,
                    };
                }

                const pusher_private_user_channel_name = `private-user-${username}`;
                if (
                    pusher_private_user_channel === null ||
                    pusher_private_user_channel.name !==
                        pusher_private_user_channel_name
                ) {
                    console.log(
                        `subscribing to ${pusher_private_user_channel_name}`
                    );
                    alert_data = {
                        title: "Connecting",
                        msg: "Subscribing",
                        type: "info",
                        timeout: 4000,
                    };

                    pusher_private_user_channel = pusher.subscribe(
                        `private-user-${username}`
                    ); // subscribe to user's unique channel

                    // subscription error occurred
                    pusher_private_user_channel.bind(
                        "pusher:subscription_error",
                        onPusherSubscriptionError
                    );

                    // subscription to their own channel succeeded
                    pusher_private_user_channel.bind(
                        "pusher:subscription_succeeded",
                        async (data: any) => {
                            console.log("subscription ok: ", data);
                            alert_data = {
                                title: "Connecting",
                                msg: `Subscribed to ${
                                    pusher_private_user_channel!.name
                                }`,
                                type: "info",
                                timeout: 4000,
                            };

                            pusher_private_user_channel!.bind(
                                "client-paired",
                                (data: any) => {
                                    const players = validatePairedPlayers(data);
                                    if (players === null) {
                                        console.error("ignoring malformed paired event");
                                        return;
                                    }
                                    maybePair(username, "client_paired", {
                                        players: players,
                                    });
                                }
                            );
                        }
                    );
                }
            }
            return username;
        };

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

    async function playSequence(sequence: string[]) {
        for (const color of sequence) {
            await lightPad(color);
        }
    }

    let userInputDisabledCount = 0;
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
                disabled = false;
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
            if (!is_connected) {
                connect();
            }

            if (is_connected) {
                await fetchOpponents(input_username);
                forceHideStartButton = true;
            } else {
                console.warn("not connected");
            }
        }
    }

    let is_connected = $state(false);
    function connect() {
        input_username = setPusherConnection()!;
        is_connected = true;
    }

    async function repeat() {
        withUserInputDisabled(async () => {
            await sleep(show_press_gap);
            await playSequence(simonContext.sequence);
        });
    }

    function isSameSeq(a1: any[], a2: any[]): boolean {
        return (
            a1.length === a2.length &&
            a1.every((element, index) => element === a2[index])
        );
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
                closeConnection();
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

    async function fetchChannels() {
        let channels: string[] = await fetch("/api/pusher/channels", {
            method: "GET",
        })
            .then((response) => {
                if (!response.ok) {
                    throw new Error("Network response was not OK");
                }
                return response.json();
            })
            .then((data) => {
                console.log({ fetch: { sent: {}, got: data } });
                return data.channels;
            });
        return channels;
    }

    async function fetchOpponents(username: string, wanted: string[] = []) {
        let available = await fetchChannels();
        available = available.map((x) =>
            x.startsWith("private-user-")
                ? x.substring("private-user-".length)
                : x
        );
        available = available.filter((name) => name !== username);
        if (available.length === 0) {
            console.warn("No available opponents");
            alert_data = {
                title: "Warning",
                msg: "No available opponents",
                type: "warning",
                timeout: 4000,
            };
        } else {
            let opponents: string[];
            if (wanted.length === 0) {
                opponents = [available[0]];
            } else {
                opponents = wanted.filter((name) => available.includes(name));
            }
            const players = [username, ...opponents];
            maybePair(username, "fetchOpponents", { players: players });
        }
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
        await lightPad(color);
        simonSend({ type: Events.Click, opt: color });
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
>
    <div class="flex items-center">
        <CloseButton
            on:click={() => (hidden1 = true)}
            class="mb-4 dark:text-white p-3 focus:ring-device-color1 focus-visible:ring-4 focus-visible:ring-device-color1 focus-visible:ring-offset-2 focus-visible:outline-none"
        />
    </div>
    <div class="flex flex-col items-center space-y-1">
        <div class="flex flex-row flex-wrap justify-center gap-1" id="gameModeSelector">
            <SettingsButton
                btnClass={isDaily === null &&
                simonContext.mode === SimonModes.Solo
                    ? "selectedGameMode"
                    : "baseGameMode"}
                on:click={() => setGameMode(SimonModes.Solo)}
                disabled={!(simonState === States.Off || simonState === States.Fail || simonState === States.Win)}
            >
                Regular
            </SettingsButton>
            <SettingsButton
                btnClass={isDaily === "daily5"
                    ? "selectedGameMode"
                    : "baseGameMode"}
                on:click={() => setGameMode("daily5")}
                disabled={!(simonState === States.Off || simonState === States.Fail || simonState === States.Win)}
            >
                Daily 5
            </SettingsButton>
            <SettingsButton
                btnClass={isDaily === "daily10"
                    ? "selectedGameMode"
                    : "baseGameMode"}
                on:click={() => setGameMode("daily10")}
                disabled={!(simonState === States.Off || simonState === States.Fail || simonState === States.Win)}
            >
                Daily 10
            </SettingsButton>
            <SettingsButton
                btnClass={isDaily === null &&
                simonContext.mode === SimonModes.Duel
                    ? "selectedGameMode"
                    : "baseGameMode"}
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
        {#if simonContext.mode === SimonModes.Duel}
            <br />
            <div>
                <input
                    type="text"
                    bind:value={input_username}
                    placeholder="username:"
                    disabled={!is_game_off || is_connected}
                />
                <SettingsButton
                    on:click={() => {
                        connect();
                    }}
                    disabled={!is_game_off || is_connected}
                >
                    {is_connected
                        ? `Connected as ${input_username}`
                        : "Connect"}
                </SettingsButton>
            </div>
            <br />
            <pre>
    input_username: {input_username}
    players: {paired_players}

    simonState: {simonState}
    mode: {simonContext.mode}</pre>
        {/if}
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
    <SettingsButton on:click={() => (hidden1 = false)}>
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
    {#if !import.meta.env.PROD}
        <pre>
simonState: {simonState}
mode: {simonContext.mode}
sequence: {simonContext.sequence}
current: {simonContext.currentSequence}</pre>
    {/if}
</header>

<section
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

    section {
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
