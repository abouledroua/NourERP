import { Router } from "express";
import * as parentLoginController from "../controllers/parentController.js";
import { authenticateToken, requirePermission } from "../middlewares/auth.js";

const router = Router();

// Staff tool (student forms): find a guardian by national ID
router.get(
  "/lookup",
  authenticateToken,
  requirePermission("students.create", "students.edit", "guardians.view"),
  parentLoginController.lookupParentByNin,
);
// Public: parent login
router.post("/login", parentLoginController.parentLogin);

// Protected routes for authenticated parent
router.get(
  "/children",
  authenticateToken,
  parentLoginController.getParentChildren,
);
router.get(
  "/children/:studentId",
  authenticateToken,
  parentLoginController.getChildDetails,
);
router.get(
  "/announcements",
  authenticateToken,
  parentLoginController.getParentAnnouncements,
);

router.put(
  "/password",
  authenticateToken,
  parentLoginController.updateParentPassword
);

export default router;
