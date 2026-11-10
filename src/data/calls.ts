import { createClient } from "agora-rtc-sdk-ng";

const agoraClient = createClient({ mode: "rtc", codec: "vp8" });

export async function startCall(conversationId: string, mode: CallMode) {
    // Fetch the token from the backend
    const response = await fetch("/api/calls/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelName: conversationId, uid: crypto.randomUUID() }),
    });

    const { token } = await response.json();

    // Join the Agora channel
    await agoraClient.join(process.env.AGORA_APP_ID, conversationId, token);

    if (mode === "video") {
        const localVideoTrack = await agoraClient.createLocalVideoTrack();
        const localAudioTrack = await agoraClient.createLocalAudioTrack();
        await agoraClient.publish([localVideoTrack, localAudioTrack]);
    } else if (mode === "voice") {
        const localAudioTrack = await agoraClient.createLocalAudioTrack();
        await agoraClient.publish([localAudioTrack]);
    }
}
