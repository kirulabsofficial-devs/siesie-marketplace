import { RtcTokenBuilder, RtcRole } from 'agora-access-token';

const appID = process.env.AGORA_APP_ID;
const appCertificate = process.env.AGORA_APP_CERTIFICATE;

export default async function handler(req, res) {
    const { channelName, uid } = req.body;

    if (!appID || !appCertificate) {
        return res.status(500).json({ error: "Agora credentials are not set." });
    }

    try {
        const role = RtcRole.PUBLISHER;
        const expirationTimeInSeconds = 3600; // 1 hour
        const currentTimestamp = Math.floor(Date.now() / 1000);
        const privilegeExpiredTs = currentTimestamp + expirationTimeInSeconds;

        const token = RtcTokenBuilder.buildTokenWithUid(
            appID,
            appCertificate,
            channelName,
            uid,
            role,
            privilegeExpiredTs
        );

        res.status(200).json({ token });
    } catch (error) {
        res.status(500).json({ error: "Failed to generate Agora token." });
    }
}