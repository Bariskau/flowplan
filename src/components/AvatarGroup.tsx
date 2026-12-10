import type { CollabParticipant } from "../types";
import Avatar from "./ui/Avatar";
import DropdownMenu, { DropdownLabel } from "./ui/DropdownMenu";

interface AvatarGroupProps {
  users: CollabParticipant[];
}

const MAX_VISIBLE = 3;

function roleOf(user: CollabParticipant) {
  return [user.isHost ? "Host" : null, user.isSelf ? "You" : null].filter(Boolean).join(" · ");
}

/**
 * Who is on this plan, in a pill the height of the other toolbar controls:
 * up to three faces, then a count. A click lists everyone.
 */
export default function AvatarGroup({ users }: AvatarGroupProps) {
  if (users.length === 0) return null;
  // You first, then the host, then everyone else.
  const ordered = [...users].sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || Number(b.isHost) - Number(a.isHost));
  const overflow = ordered.length > MAX_VISIBLE;
  const visible = ordered.slice(0, overflow ? MAX_VISIBLE - 1 : MAX_VISIBLE);
  const hidden = ordered.length - visible.length;
  const label = ordered.length === 1 ? `${ordered[0].username}${roleOf(ordered[0]) ? ` · ${roleOf(ordered[0])}` : ""}` : `${ordered.length} people on this plan`;

  return (
    <DropdownMenu
      align="right"
      trigger={
        <button type="button" className="fp-avatars" aria-label={label} title={label}>
          {visible.map((user, index) => (
            <span key={user.sessionId} className="fp-avatars-face" style={{ zIndex: visible.length - index }}>
              <Avatar user={user} size="xs" />
            </span>
          ))}
          {hidden > 0 && <span className="fp-avatars-more">+{hidden}</span>}
        </button>
      }
    >
      <DropdownLabel>{ordered.length === 1 ? "On this plan" : `${ordered.length} on this plan`}</DropdownLabel>
      <div className="max-h-[280px] min-w-[220px] overflow-y-auto">
        {ordered.map((user) => (
          <div key={user.sessionId} className="flex items-center gap-2.5 rounded-[8px] px-2 py-1.5">
            <Avatar user={user} size="xs" />
            <span className="min-w-0 flex-1 truncate text-[12.5px] text-white/88">{user.username}</span>
            {roleOf(user) && <span className="shrink-0 text-[11px] text-white/40">{roleOf(user)}</span>}
          </div>
        ))}
      </div>
    </DropdownMenu>
  );
}
