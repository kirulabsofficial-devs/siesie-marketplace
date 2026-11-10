import { createClient } from "agora-rtc-sdk-ng";
import { useState, useEffect } from "react";

const agoraClient = createClient({ mode: "rtc", codec: "vp8" });

export async function startCall(conversationId: string, mode: CallMode) {
    try {
        console.log("Fetching Agora token...");
        const response = await fetch("/api/calls/token", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ channelName: conversationId, uid: crypto.randomUUID() }),
        });

        if (!response.ok) {
            throw new Error("Failed to fetch Agora token");
        }

        const { token } = await response.json();
        console.log("Joining Agora channel...");
        await agoraClient.join(process.env.AGORA_APP_ID, conversationId, token);

        if (mode === "video") {
            const localVideoTrack = await agoraClient.createLocalVideoTrack();
            const localAudioTrack = await agoraClient.createLocalAudioTrack();
            await agoraClient.publish([localVideoTrack, localAudioTrack]);
        } else if (mode === "voice") {
            const localAudioTrack = await agoraClient.createLocalAudioTrack();
            await agoraClient.publish([localAudioTrack]);
        }
    } catch (error) {
        console.error("Error starting call:", error);
        alert("Failed to start the call. Please try again.");
    }
}

export async function endCall() {
    try {
        await agoraClient.leave();
        console.log("Call ended successfully.");
    } catch (error) {
        console.error("Error ending call:", error);
        alert("Failed to end the call. Please try again.");
    }
}

export function useCallState() {
    const [callState, setCallState] = useState<"idle" | "calling" | "in-call">("idle");

    useEffect(() => {
        const handleConnectionStateChange = (curState: string) => {
            if (curState === "CONNECTED") {
                setCallState("in-call");
            } else if (curState === "DISCONNECTED") {
                setCallState("idle");
            }
        };

        agoraClient.on("connection-state-change", handleConnectionStateChange);

        return () => {
            agoraClient.off("connection-state-change", handleConnectionStateChange);
        };
    }, []);

    return callState;
}