import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { PasswordRecovery } from "#/components/password-recovery";

export const Route = createFileRoute("/reset-password")({
	validateSearch: z.object({
		token: z.string().optional(),
		error: z.string().optional(),
	}),
	head: () => ({
		meta: [
			{ title: "Choose a password · Eventual" },
			{ name: "referrer", content: "no-referrer" },
			{ name: "robots", content: "noindex" },
		],
	}),
	component: ResetPassword,
});

function ResetPassword() {
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	// Keep the token in memory and take it out of the address bar, so it isn't
	// left in browser history or picked up by anything that reads the URL.
	const [token] = useState(search.token);
	const error = search.error;
	const inAddress = Boolean(search.token);
	useEffect(() => {
		if (inAddress)
			void navigate({ search: { error }, replace: true, resetScroll: false });
	}, [inAddress, error, navigate]);
	return (
		<PasswordRecovery mode="reset" token={token} invalid={Boolean(error)} />
	);
}
