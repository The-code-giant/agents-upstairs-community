import { discover } from "../extensions/discover";
console.table(discover(process.env.PATH ?? ""));
console.log(
  "Local executable discovery only. Account access, quota and billing are unverified.",
);
