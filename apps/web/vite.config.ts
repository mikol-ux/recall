import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const API_TARGET = process.env.VITE_API_TARGET ?? "http://127.0.0.1:3000";

export default defineConfig({
	plugins: [react()],
	server: {
		port: 5173,
		proxy: {
			"/api": {
				target: API_TARGET,
				changeOrigin: true,
				ws: true,
			},
			"/health": { target: API_TARGET, changeOrigin: true },
			"/ready": { target: API_TARGET, changeOrigin: true },
			"/docs": { target: API_TARGET, changeOrigin: true },
			"/metrics": { target: API_TARGET, changeOrigin: true },
		},
	},
});
