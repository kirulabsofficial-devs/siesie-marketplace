import { startCall, endCall } from "../data/calls";

function CallOverlay({ conversation, mode }) {
    return (
        <div className="call-overlay">
            <button onClick={() => startCall(conversation.id, mode)}>Start Call</button>
            <button onClick={endCall}>End Call</button>
        </div>
    );
}
