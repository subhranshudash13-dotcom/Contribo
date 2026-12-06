import {
  apiError,
  apiOk,
  requireUserMutation,
  isNextResponse,
  privateNoStoreHeaders,
} from "@/lib/api";
import { recoverFailedReminder } from "@/lib/repositories/reminders";
import { safeLogError } from "@/lib/security";

export async function POST(
  req: Request,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireUserMutation(req);
    if (isNextResponse(auth)) return auth;
    const { id } = await props.params;
    if (!id || id.length > 200) return apiError("Invalid reminder job id", 400);
    if (!(await recoverFailedReminder(auth.userId, id)))
      return apiError("Reminder is unavailable for recovery", 409);
    return apiOk(
      { success: true, status: "SCHEDULED" },
      200,
      privateNoStoreHeaders(),
    );
  } catch (error) {
    safeLogError("Reminder recovery failed:", error);
    return apiError("Failed to recover reminder", 500);
  }
}
