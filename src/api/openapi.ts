type Schema = Record<string, unknown>;

const STRING_LIST: Schema = { type: "array", items: { type: "string" } };

const json = (description: string, schema: Schema): Schema => ({
	description,
	content: { "application/json": { schema } },
});

const failure = (description: string): Schema =>
	json(description, { $ref: "#/components/schemas/Error" });

const ADVISOR_FAILURES = {
	"500": failure("The advisor operation failed."),
	"503": failure("The advisor is unavailable, because the plugin is not running."),
};

/**
 * OpenAPI 3 description of the panel's routes, which the server lists in its API
 * documentation. A test holds the paths to the routes the router mounts.
 */
export const OPEN_API_DOCUMENT = {
	openapi: "3.0.0",
	info: {
		title: "NMEA 2000 Emitter Cannon API",
		version: "1.0.0",
		description:
			"Routes behind the configuration panel. On a secured server they need an administrator.",
	},
	servers: [{ url: "/plugins/signalk-nmea2000-emitter-cannon" }],
	paths: {
		"/api/status": {
			get: {
				summary: "Whether the plugin runs, and what each conversion has sent.",
				responses: {
					"200": json("The status.", {
						type: "object",
						required: [
							"pluginRunning",
							"nmea2000Ready",
							"busWriterAttached",
							"enabledCount",
							"totalConversions",
							"perConversion",
							"startTime",
						],
						properties: {
							pluginRunning: { type: "boolean" },
							output: {
								type: "object",
								properties: {
									dryRun: { type: "boolean" },
									attempted: { type: "integer" },
									accepted: { type: "integer" },
									rejected: { type: "integer" },
									failed: { type: "integer" },
									previewed: { type: "integer" },
									messagesPerSecond: { type: "number" },
									estimatedBusPercent: { type: "number" },
									preview: {
										type: "object",
										properties: {
											at: { type: "integer" },
											pgn: { type: "integer" },
											dst: { type: "integer" },
											prio: { type: "integer" },
											fields: STRING_LIST,
										},
									},
								},
							},
							nmea2000Ready: { type: "boolean" },
							busWriterAttached: {
								type: "boolean",
								description:
									"False when consecutive output events found no Signal K listener. A listener does not establish physical delivery.",
							},
							enabledCount: { type: "integer" },
							totalConversions: { type: "integer" },
							perConversion: {
								type: "array",
								items: {
									type: "object",
									required: ["key", "title", "enabled", "emitCount"],
									properties: {
										key: { type: "string" },
										title: { type: "string" },
										enabled: { type: "boolean" },
										emitCount: { type: "integer" },
										publishers: { type: "object", additionalProperties: { type: "string" } },
										conflictingPaths: STRING_LIST,
										inputPaths: STRING_LIST,
										staleInputPaths: STRING_LIST,
										inputPathLastSeenMs: {
											type: "object",
											additionalProperties: { type: "number" },
										},
										inputPathTimestamps: {
											type: "object",
											description: "Signal K sample time or receipt time in Unix milliseconds.",
											additionalProperties: { type: "integer" },
										},
										lastEmitMs: { type: "number" },
										inputCount: { type: "integer" },
										lastInputMs: { type: "number" },
										activityStale: { type: "boolean" },
										expectedActivityMs: { type: "number" },
										sourceFilterDropCount: { type: "integer" },
										nmea2000EchoDropCount: { type: "integer" },
										lastErrorMessage: { type: "string" },
									},
								},
							},
							startTime: { type: "integer", description: "Milliseconds since 1970, or 0." },
						},
					}),
				},
			},
		},
		"/api/conversions": {
			get: {
				summary: "The conversion catalog, also while the plugin is disabled.",
				responses: {
					"200": json("The catalog.", {
						type: "object",
						required: ["conversions"],
						properties: {
							conversions: {
								type: "array",
								items: {
									type: "object",
									required: ["key", "title", "canResend", "pgns", "category", "presets", "paths"],
									properties: {
										key: { type: "string" },
										title: { type: "string" },
										canResend: { type: "boolean" },
										pgns: STRING_LIST,
										category: { type: "string" },
										presets: STRING_LIST,
										paths: STRING_LIST,
									},
								},
							},
						},
					}),
				},
			},
		},
		"/api/paths": {
			get: {
				summary: "Signal K paths that currently have a value.",
				responses: {
					"200": json("The paths.", {
						type: "object",
						required: ["paths"],
						properties: { paths: STRING_LIST },
					}),
				},
			},
		},
		"/api/sources": {
			get: {
				summary: "Sources that report one Signal K path.",
				parameters: [{ name: "path", in: "query", required: true, schema: { type: "string" } }],
				responses: {
					"200": json("The sources.", {
						type: "object",
						required: ["sources"],
						properties: { sources: STRING_LIST },
					}),
					"400": failure("The path is missing, empty, or given more than once."),
				},
			},
		},
		"/api/advisor/review": {
			post: {
				summary: "Run a review now.",
				responses: {
					"200": json("The review.", {
						type: "object",
						required: ["result"],
						properties: { result: { type: "object" } },
					}),
					...ADVISOR_FAILURES,
				},
			},
		},
		"/api/advisor/pending": {
			get: {
				summary: "The latest review and the suggestions still open.",
				responses: {
					"200": json("The open suggestions.", {
						type: "object",
						required: ["result"],
						properties: { result: { type: "object" } },
					}),
					...ADVISOR_FAILURES,
				},
			},
		},
		"/api/advisor/apply": {
			post: {
				summary: "Apply or dismiss suggestions. Applying one changes the saved settings.",
				requestBody: {
					required: true,
					content: {
						"application/json": {
							schema: {
								type: "object",
								required: ["decisions"],
								properties: {
									decisions: {
										type: "array",
										items: {
											type: "object",
											required: ["optionKey", "approved"],
											properties: {
												optionKey: { type: "string" },
												approved: { type: "boolean" },
												action: { type: "string", enum: ["enable", "disable", "clear-source"] },
												clearSources: {
													type: "array",
													description: 'Required with "clear-source", and not allowed otherwise.',
													items: {
														type: "object",
														required: ["path", "pinned"],
														properties: {
															path: { type: "string" },
															pinned: { type: "string" },
														},
													},
												},
											},
										},
									},
								},
							},
						},
					},
				},
				responses: {
					"200": json("How many suggestions were applied.", {
						type: "object",
						required: ["applied"],
						properties: { applied: { type: "integer" } },
					}),
					"400": failure("A decision is malformed."),
					...ADVISOR_FAILURES,
				},
			},
		},
		"/api/advisor/questdb-test": {
			post: {
				summary: "Check the connection to the configured QuestDB.",
				responses: {
					"200": json("The result.", { type: "object" }),
					...ADVISOR_FAILURES,
				},
			},
		},
	},
	components: {
		schemas: {
			Error: {
				type: "object",
				required: ["error"],
				properties: { error: { type: "string" } },
			},
		},
	},
};
