import { createClient, IAgoraRTCClient, ILocalTrack } from "agora-rtc-sdk-ng";

const agoraClient: IAgoraRTCClient = createClient({ mode: "rtc", codec: "vp8" });
let localTracks: ILocalTrack[] = [];

export async function startCall(conversationId: string, mode: CallMode) {
    const response = await fetch("/api/calls/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, mode }),
    });

    const { token, channelName, uid } = await response.json();

    await agoraClient.join(process.env.AGORA_APP_ID, channelName, token, uid);

    if (mode === "video") {
        const localVideoTrack = await agoraClient.createLocalVideoTrack();
        const localAudioTrack = await agoraClient.createLocalAudioTrack();
        localTracks = [localVideoTrack, localAudioTrack];
        await agoraClient.publish(localTracks);
    } else if (mode === "voice") {
        const localAudioTrack = await agoraClient.createLocalAudioTrack();
        localTracks = [localAudioTrack];
        await agoraClient.publish(localTracks);
    }
}

export async function endCall() {
    localTracks.forEach((track) => track.close());
    await agoraClient.leave();
}
