import { useEffect, useState } from "react";
import { organizationMembersList, type OrganizationMember } from "../../organizations/public.js";

const MEMBER_PAGE_SIZE = 100;
const MAX_MEMBER_PAGES = 50;

export function useOrganizationMembers(organizationId: string | null) {
  const [membersByUserId, setMembersByUserId] = useState<Record<string, OrganizationMember>>({});
  useEffect(() => {
    if (!organizationId) { setMembersByUserId({}); return; }
    let active = true;
    setMembersByUserId({});
    void (async () => {
      const byUserId: Record<string, OrganizationMember> = {};
      let cursor: string | undefined;
      for (let pageIndex = 0; pageIndex < MAX_MEMBER_PAGES; pageIndex += 1) {
        const page = await organizationMembersList(organizationId, cursor, MEMBER_PAGE_SIZE);
        if (!active) return;
        for (const member of page.members) byUserId[member.user_id] = member;
        if (!page.next_cursor) break;
        cursor = page.next_cursor;
      }
      if (active) setMembersByUserId(byUserId);
    })().catch(() => undefined);
    return () => { active = false; };
  }, [organizationId]);
  return membersByUserId;
}
