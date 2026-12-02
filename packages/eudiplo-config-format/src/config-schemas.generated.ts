// Generated from schemas/v*/. Run pnpm schemas:sync.
export const CONFIG_SCHEMAS: Record<string, any>[] = [
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/AttributeProviderConfigFile.schema.json",
    "title": "AttributeProviderConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/AttributeProviderConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CreateAttributeProviderDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CreateAttributeProviderDto": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Unique attribute provider identifier."
          },
          "name": {
            "type": "string",
            "minLength": 1,
            "description": "Display name of the attribute provider."
          },
          "description": {
            "anyOf": [
              {
                "type": "string",
                "minLength": 1
              },
              {
                "type": "null"
              }
            ],
            "description": "Optional attribute provider description."
          },
          "url": {
            "type": "string",
            "format": "uri",
            "description": "Base URL of the attribute provider endpoint."
          },
          "auth": {
            "oneOf": [
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "none",
                    "description": "Disable authentication for attribute provider calls."
                  }
                },
                "required": [
                  "type"
                ],
                "additionalProperties": false,
                "description": "No authentication variant."
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "apiKey",
                    "description": "Use API key authentication."
                  },
                  "config": {
                    "type": "object",
                    "properties": {
                      "headerName": {
                        "type": "string",
                        "minLength": 1,
                        "description": "HTTP header name carrying the API key."
                      },
                      "value": {
                        "type": "string",
                        "minLength": 1,
                        "description": "API key value."
                      }
                    },
                    "required": [
                      "headerName",
                      "value"
                    ],
                    "additionalProperties": false,
                    "description": "API key authentication settings."
                  }
                },
                "required": [
                  "type",
                  "config"
                ],
                "additionalProperties": false,
                "description": "API key authentication variant."
              }
            ],
            "description": "Authentication configuration for outbound provider requests."
          }
        },
        "required": [
          "id",
          "name",
          "url",
          "auth"
        ],
        "additionalProperties": false,
        "title": "CreateAttributeProviderDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/ClientConfigFile.schema.json",
    "title": "ClientConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/ClientConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CreateClientDto"
          },
          {
            "type": "object",
            "required": [
              "clientId"
            ],
            "properties": {
              "clientId": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CreateClientDto": {
        "type": "object",
        "properties": {
          "clientId": {
            "type": "string",
            "minLength": 1,
            "pattern": "^[A-Za-z0-9._:-]+$",
            "description": "Unique client identifier."
          },
          "secret": {
            "description": "Optional client secret for confidential clients.",
            "type": "string",
            "minLength": 1
          },
          "description": {
            "description": "Optional human-readable client description.",
            "type": "string",
            "minLength": 1
          },
          "roles": {
            "minItems": 1,
            "type": "array",
            "items": {
              "type": "string",
              "enum": [
                "presentation:manage",
                "presentation:request",
                "issuance:manage",
                "issuance:offer",
                "clients:manage",
                "users:manage",
                "tenants:manage",
                "tenant:admin",
                "registrar:manage"
              ]
            },
            "description": "Roles assigned to the client. At least one role is required."
          },
          "allowedPresentationConfigs": {
            "description": "Optional allow-list of presentation config ids this client can use.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "allowedIssuanceConfigs": {
            "description": "Optional allow-list of issuance config ids this client can use.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "clientId",
          "roles"
        ],
        "additionalProperties": false,
        "title": "CreateClientDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/CredentialConfigFile.schema.json",
    "title": "CredentialConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/CredentialConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CredentialConfigCreate"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CredentialConfigCreate": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Credential configuration identifier."
          },
          "description": {
            "description": "Optional description for operators and tooling.",
            "type": [
              "string",
              "null"
            ]
          },
          "config": {
            "type": "object",
            "properties": {
              "format": {
                "type": "string",
                "enum": [
                  "mso_mdoc",
                  "dc+sd-jwt"
                ],
                "description": "Credential format emitted by this configuration."
              },
              "display": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "locale": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Locale tag for the display entry."
                    },
                    "name": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Human-readable field name."
                    },
                    "description": {
                      "description": "Optional field description for this locale.",
                      "type": "string"
                    },
                    "background_color": {
                      "description": "Optional background color for card-style rendering.",
                      "type": "string"
                    },
                    "text_color": {
                      "description": "Optional text color for card-style rendering.",
                      "type": "string"
                    },
                    "background_image": {
                      "description": "Optional background image.",
                      "type": "object",
                      "properties": {
                        "uri": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Image URI."
                        }
                      },
                      "required": [
                        "uri"
                      ],
                      "additionalProperties": false
                    },
                    "logo": {
                      "description": "Optional logo image.",
                      "type": "object",
                      "properties": {
                        "uri": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Image URI."
                        }
                      },
                      "required": [
                        "uri"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "required": [
                    "locale",
                    "name"
                  ],
                  "additionalProperties": false
                },
                "description": "Display metadata shown by wallets."
              },
              "scope": {
                "description": "Optional OAuth scope associated with this credential type.",
                "type": "string"
              },
              "docType": {
                "description": "Optional mDoc document type.",
                "type": "string"
              },
              "keyAttestationsRequired": {
                "description": "Optional key attestation requirements.",
                "type": "object",
                "properties": {
                  "key_storage": {
                    "description": "Required key storage attestations.",
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "user_authentication": {
                    "description": "Required user authentication attestations.",
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  }
                },
                "additionalProperties": false
              },
              "proofTypesSupported": {
                "description": "Supported proof types for issuance requests.",
                "type": "array",
                "items": {
                  "type": "string",
                  "enum": [
                    "jwt",
                    "attestation"
                  ]
                }
              },
              "credentialReusePolicy": {
                "description": "Optional PID/EAA reuse policy published in credential metadata.",
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1
                  },
                  "options": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "details": {
                          "minItems": 1,
                          "type": "array",
                          "items": {
                            "type": "string",
                            "enum": [
                              "once_only",
                              "limited_time",
                              "limited-time",
                              "rotating-batch",
                              "per-relying-party"
                            ]
                          }
                        },
                        "batch_size": {
                          "type": "integer",
                          "minimum": 2,
                          "maximum": 9007199254740991
                        },
                        "reissue_trigger_unused": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 9007199254740991
                        },
                        "reissue_trigger_lifetime_left": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 9007199254740991
                        }
                      },
                      "required": [
                        "details"
                      ],
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "id"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "format",
              "display"
            ],
            "additionalProperties": false,
            "description": "Issuer metadata-facing credential configuration."
          },
          "fields": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/CredentialConfigCreate/$defs/__schema0"
            },
            "description": "Claim field definitions for credential issuance."
          },
          "attributeProviderId": {
            "description": "Optional attribute provider id used to resolve claim values.",
            "type": [
              "string",
              "null"
            ]
          },
          "webhookEndpointId": {
            "description": "Optional webhook endpoint id notified during issuance events.",
            "type": [
              "string",
              "null"
            ]
          },
          "vct": {
            "description": "Optional VCT value or structured VCT metadata.",
            "anyOf": [
              {
                "type": "string"
              },
              {
                "type": "object",
                "properties": {
                  "vct": {
                    "description": "VCT identifier.",
                    "type": "string"
                  },
                  "name": {
                    "description": "Human-readable VCT name.",
                    "type": "string"
                  },
                  "description": {
                    "description": "Optional VCT description.",
                    "type": "string"
                  },
                  "extends": {
                    "description": "Optional base VCT reference.",
                    "type": "string"
                  },
                  "extends#integrity": {
                    "description": "Integrity hash for the extends reference.",
                    "type": "string"
                  },
                  "schema_uri": {
                    "description": "Optional schema URI for the VCT.",
                    "type": "string"
                  },
                  "schema_uri#integrity": {
                    "description": "Integrity hash for schema_uri.",
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "keyBinding": {
            "description": "Enable key binding requirements.",
            "type": "boolean"
          },
          "keyChainId": {
            "description": "Optional key chain id used for credential signing.",
            "type": "string",
            "minLength": 1
          },
          "statusManagement": {
            "description": "Enable status management for issued credentials.",
            "type": "boolean"
          },
          "activeCredentials": {
            "description": "Optional issuer-side policy limiting simultaneously active credentials per subject. Requires statusManagement.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "enabled": {
                    "type": "boolean",
                    "description": "Ensure a subject has at most one active credential of this configuration."
                  },
                  "tracking": {
                    "description": "How the subject's active credential set is tracked. Only 'internal' (pseudonymous, issuer-side) is currently supported.",
                    "type": "string",
                    "enum": [
                      "internal"
                    ]
                  }
                },
                "required": [
                  "enabled"
                ],
                "additionalProperties": false,
                "description": "Issuer-side policy limiting the number of simultaneously active credentials per subject."
              },
              {
                "type": "null"
              }
            ]
          },
          "iaeActions": {
            "description": "Optional in-app experience actions for wallet flows.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "oneOf": [
                    {
                      "type": "object",
                      "properties": {
                        "type": {
                          "type": "string",
                          "const": "openid4vp_presentation",
                          "description": "Trigger an OpenID4VP presentation action."
                        },
                        "label": {
                          "description": "Optional UI label for the action.",
                          "type": "string"
                        },
                        "presentationConfigId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Presentation configuration id to execute."
                        }
                      },
                      "required": [
                        "type",
                        "presentationConfigId"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "type": {
                          "type": "string",
                          "const": "redirect_to_web",
                          "description": "Trigger a redirect-to-web action."
                        },
                        "label": {
                          "description": "Optional UI label for the action.",
                          "type": "string"
                        },
                        "url": {
                          "type": "string",
                          "format": "uri",
                          "description": "Destination URL for the redirect action."
                        },
                        "callbackUrl": {
                          "description": "Optional callback URL after redirect completion.",
                          "type": "string",
                          "format": "uri"
                        },
                        "description": {
                          "description": "Optional action description.",
                          "type": "string"
                        }
                      },
                      "required": [
                        "type",
                        "url"
                      ],
                      "additionalProperties": false
                    }
                  ],
                  "description": "In-app experience action definitions."
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "sdJwtTrustFormat": {
            "description": "Trust format used for SD-JWT verification metadata.",
            "anyOf": [
              {
                "type": "string",
                "enum": [
                  "x5c",
                  "federation"
                ]
              },
              {
                "type": "null"
              }
            ]
          },
          "lifeTime": {
            "description": "Credential lifetime in seconds.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "schemaMeta": {
            "description": "Optional schema metadata and trust bindings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "id": {
                    "description": "Optional schema metadata identifier.",
                    "type": "string"
                  },
                  "name": {
                    "description": "Optional schema metadata name.",
                    "type": "string"
                  },
                  "version": {
                    "type": "string",
                    "description": "Schema metadata version."
                  },
                  "rulebookURI": {
                    "description": "Optional rulebook URI reference.",
                    "type": "string"
                  },
                  "attestationLoS": {
                    "type": "string",
                    "enum": [
                      "iso_18045_high",
                      "iso_18045_moderate",
                      "iso_18045_enhanced-basic",
                      "iso_18045_basic"
                    ],
                    "description": "Assurance level for attestation requirements."
                  },
                  "bindingType": {
                    "type": "string",
                    "enum": [
                      "claim",
                      "key",
                      "biometric",
                      "none"
                    ],
                    "description": "Subject binding type."
                  },
                  "schemaURIs": {
                    "description": "Optional schema URI entries.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "credentialConfigId": {
                          "description": "Optional credential configuration id this schema URI applies to.",
                          "type": "string"
                        },
                        "format": {
                          "description": "Optional credential format for this schema URI.",
                          "type": "string"
                        },
                        "uri": {
                          "description": "Schema URI reference.",
                          "type": "string"
                        },
                        "meta": {
                          "description": "Optional metadata attached to the schema URI.",
                          "type": "object",
                          "propertyNames": {
                            "type": "string"
                          },
                          "additionalProperties": {}
                        }
                      },
                      "additionalProperties": false
                    }
                  },
                  "trustedAuthorities": {
                    "description": "Optional trusted authority entries.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "trustListId": {
                          "description": "Optional trust list id.",
                          "type": "string"
                        },
                        "frameworkType": {
                          "description": "Trust framework type.",
                          "type": "string",
                          "enum": [
                            "aki",
                            "etsi_tl",
                            "openid_federation"
                          ]
                        },
                        "value": {
                          "description": "Framework-specific authority value.",
                          "type": "string"
                        },
                        "verificationMethod": {
                          "description": "Verification method descriptor.",
                          "anyOf": [
                            {
                              "type": "object",
                              "propertyNames": {
                                "type": "string"
                              },
                              "additionalProperties": {}
                            },
                            {
                              "type": "string"
                            }
                          ]
                        }
                      },
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "version",
                  "attestationLoS",
                  "bindingType"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "embeddedDisclosurePolicy": {
            "description": "Optional embedded disclosure policy.",
            "anyOf": [
              {
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "attestationBased",
                        "description": "Attestation-based policy discriminator."
                      },
                      "values": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "properties": {
                            "claims": {
                              "description": "Claims constraints considered by policy evaluation.",
                              "type": "array",
                              "items": {}
                            },
                            "credentials": {
                              "type": "array",
                              "items": {},
                              "description": "Credential constraints considered by policy evaluation."
                            },
                            "credential_sets": {
                              "description": "Optional credential set constraints.",
                              "type": "array",
                              "items": {}
                            }
                          },
                          "required": [
                            "credentials"
                          ],
                          "additionalProperties": false
                        },
                        "description": "Attestation requirements used for policy enforcement."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "none",
                        "description": "No disclosure policy enforcement."
                      }
                    },
                    "required": [
                      "policy"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "allowList",
                        "description": "Allow-list based policy discriminator."
                      },
                      "values": {
                        "type": "array",
                        "items": {
                          "type": "string"
                        },
                        "description": "Allowed values for policy checks."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "rootOfTrust",
                        "description": "Root-of-trust policy discriminator."
                      },
                      "values": {
                        "type": "string",
                        "description": "Root-of-trust identifier or reference."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "Embedded disclosure policy configuration."
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "id",
          "config",
          "fields"
        ],
        "additionalProperties": false,
        "description": "Payload for creating credential issuance configuration.",
        "$defs": {
          "__schema0": {
            "type": "object",
            "properties": {
              "path": {
                "type": "array",
                "items": {
                  "type": [
                    "string",
                    "number",
                    "null"
                  ]
                },
                "description": "Path to this claim inside the credential payload."
              },
              "type": {
                "type": "string",
                "enum": [
                  "string",
                  "number",
                  "integer",
                  "boolean",
                  "object",
                  "array"
                ],
                "description": "Data type of the claim value."
              },
              "defaultValue": {
                "description": "Optional default value for this field."
              },
              "mandatory": {
                "description": "Whether the field is required at issuance time.",
                "type": "boolean"
              },
              "disclosable": {
                "description": "Whether the claim is selectively disclosable.",
                "type": "boolean"
              },
              "namespace": {
                "description": "Optional namespace for claim grouping.",
                "type": "string"
              },
              "display": {
                "description": "Localized display metadata for this field.",
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "locale": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Locale tag for the display entry."
                    },
                    "name": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Human-readable field name."
                    },
                    "description": {
                      "description": "Optional field description for this locale.",
                      "type": "string"
                    }
                  },
                  "required": [
                    "locale",
                    "name"
                  ],
                  "additionalProperties": false
                }
              },
              "constraints": {
                "description": "Optional validation constraints for the claim value.",
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {}
              },
              "children": {
                "description": "Nested child claim definitions for object or array fields.",
                "type": "array",
                "items": {
                  "$ref": "#/$defs/CredentialConfigCreate/$defs/__schema0"
                }
              }
            },
            "required": [
              "path",
              "type"
            ],
            "additionalProperties": false
          }
        },
        "title": "CredentialConfigCreate"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/FederationTrustAnchorConfigFile.schema.json",
    "title": "FederationTrustAnchorConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/FederationTrustAnchorConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CreateFederationTrustAnchorDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CreateFederationTrustAnchorDto": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "maxLength": 255,
            "pattern": "^[A-Za-z0-9._-]+$",
            "description": "Unique identifier of the trust anchor in the tenant."
          },
          "entityId": {
            "type": "string",
            "minLength": 1,
            "maxLength": 2048,
            "description": "Entity identifier of the trust anchor, exactly as configured in `federation.trustAnchors` and DCQL `openid_federation` values."
          },
          "description": {
            "anyOf": [
              {
                "type": "string",
                "minLength": 1,
                "maxLength": 1000
              },
              {
                "type": "null"
              }
            ],
            "description": "Optional description of the trust anchor."
          },
          "jwks": {
            "type": "object",
            "properties": {
              "keys": {
                "minItems": 1,
                "maxItems": 20,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "kty": {
                      "type": "string",
                      "enum": [
                        "EC",
                        "RSA",
                        "OKP"
                      ],
                      "description": "Key type of the public federation key."
                    },
                    "kid": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 256,
                      "description": "Key ID. Federation statements name their signing key with `kid`."
                    }
                  },
                  "required": [
                    "kty",
                    "kid"
                  ],
                  "additionalProperties": {},
                  "description": "Public federation key of the trust anchor as a JWK."
                },
                "description": "The trust anchor's federation keys."
              }
            },
            "required": [
              "keys"
            ],
            "additionalProperties": false,
            "description": "JWK set with the federation keys of the trust anchor, obtained out of band (OpenID Federation 1.0 Section 10.2)."
          }
        },
        "required": [
          "id",
          "entityId",
          "jwks"
        ],
        "additionalProperties": false,
        "title": "CreateFederationTrustAnchorDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/IssuanceConfigFile.schema.json",
    "title": "IssuanceConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/IssuanceConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "$ref": "#/$defs/IssuanceConfig"
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "IssuanceConfig": {
        "type": "object",
        "properties": {
          "batchSize": {
            "description": "Optional issuance batch size.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "dPopRequired": {
            "description": "Require DPoP proofs for issuance endpoints.",
            "type": "boolean"
          },
          "walletAttestationRequired": {
            "description": "Default wallet attestation requirement for managed authorization servers.",
            "type": "boolean"
          },
          "walletProviderTrustLists": {
            "description": "Shared wallet provider trust lists for key attestations and default authorization server wallet authentication.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "trustListId": {
                  "type": "string",
                  "minLength": 1
                },
                "url": {
                  "description": "URL of the wallet provider trust list.",
                  "type": "string",
                  "format": "uri"
                },
                "verifierKey": {
                  "description": "Optional verifier key material used for trust list verification.",
                  "type": "object",
                  "propertyNames": {
                    "type": "string"
                  },
                  "additionalProperties": {}
                },
                "verifierX509Der": {
                  "description": "Optional verifier certificate in DER/base64 form.",
                  "type": "string"
                }
              },
              "additionalProperties": false
            }
          },
          "signingKeyId": {
            "description": "Default signing key chain id for credential issuance.",
            "type": "string",
            "minLength": 1
          },
          "authorizationServers": {
            "minItems": 1,
            "type": "array",
            "items": {
              "oneOf": [
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "external",
                      "description": "Use an externally managed authorization server."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "issuer": {
                      "type": "string",
                      "format": "uri",
                      "description": "Issuer URL for the external authorization server."
                    },
                    "sessionBinding": {
                      "description": "Explicit mapping from an external access-token claim to an existing issuance session.",
                      "type": "object",
                      "properties": {
                        "method": {
                          "type": "string",
                          "const": "access_token_claim",
                          "description": "Read the correlation value from a configured access-token claim."
                        },
                        "claim": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Claim name that contains the issuance-session correlation value."
                        }
                      },
                      "required": [
                        "method",
                        "claim"
                      ],
                      "additionalProperties": false
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "issuer"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "oid4vp",
                      "description": "Use OID4VP-based authorization server chaining."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "presentationConfigId": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Presentation configuration id used during authorization."
                    },
                    "immediateWalletRedirect": {
                      "description": "Redirect wallets immediately after authorization response creation.",
                      "type": "boolean"
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "presentationConfigId"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "chained",
                      "description": "Use upstream OIDC as authorization source."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "upstream": {
                      "type": "object",
                      "properties": {
                        "issuer": {
                          "type": "string",
                          "format": "uri",
                          "description": "Upstream OIDC issuer URL."
                        },
                        "clientId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Client id for upstream OIDC authentication."
                        },
                        "clientSecret": {
                          "description": "Optional client secret for upstream OIDC authentication.",
                          "type": "string",
                          "minLength": 1
                        },
                        "scopes": {
                          "description": "Optional scopes requested from the upstream issuer.",
                          "type": "array",
                          "items": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "required": [
                        "issuer",
                        "clientId"
                      ],
                      "additionalProperties": false,
                      "description": "Upstream OIDC connection settings."
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "upstream"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "built-in",
                      "description": "Use EUDIPLO built-in authorization server."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id"
                  ],
                  "additionalProperties": false
                }
              ],
              "description": "Supported authorization server configurations."
            },
            "description": "Configured authorization server entries."
          },
          "federation": {
            "description": "Optional OpenID Federation settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "role": {
                    "description": "Federation role for this issuer.",
                    "type": "string",
                    "enum": [
                      "trust_anchor",
                      "intermediate",
                      "leaf"
                    ]
                  },
                  "mode": {
                    "description": "Federation operation mode.",
                    "type": "string",
                    "enum": [
                      "federation-only",
                      "hybrid"
                    ]
                  },
                  "entityId": {
                    "description": "Optional local federation entity id.",
                    "type": "string"
                  },
                  "enforceSigningPolicy": {
                    "description": "Enforce strict signing policy checks.",
                    "type": "boolean"
                  },
                  "cacheTtlSeconds": {
                    "description": "Cache time-to-live for federation metadata in seconds.",
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 9007199254740991
                  },
                  "trustAnchors": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "entityId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Federation trust anchor entity id."
                        },
                        "entityConfigurationUri": {
                          "type": "string",
                          "format": "uri",
                          "description": "Entity configuration URI for the trust anchor."
                        }
                      },
                      "required": [
                        "entityId",
                        "entityConfigurationUri"
                      ],
                      "additionalProperties": false
                    },
                    "description": "Federation trust anchors."
                  }
                },
                "required": [
                  "trustAnchors"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "registrationCertificate": {
            "description": "Optional registration certificate settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "enabled": {
                    "description": "Enable issuer registration certificate support.",
                    "type": "boolean"
                  },
                  "mode": {
                    "description": "How registration certificate data is provided.",
                    "type": "string",
                    "enum": [
                      "import",
                      "generate"
                    ]
                  },
                  "jwt": {
                    "description": "Optional registration certificate JWT when using import mode.",
                    "type": "string"
                  },
                  "privacyPolicy": {
                    "description": "Optional privacy policy URI.",
                    "type": "string"
                  },
                  "supportUri": {
                    "description": "Optional support URI.",
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "display": {
            "description": "Localized issuer metadata shown to wallets.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "name": {
                  "description": "Issuer display name.",
                  "type": "string"
                },
                "locale": {
                  "description": "Locale tag for this display entry.",
                  "type": "string"
                },
                "logo": {
                  "description": "Optional issuer logo metadata.",
                  "type": "object",
                  "properties": {
                    "uri": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Logo URI."
                    },
                    "alt_text": {
                      "description": "Optional localized alternative text.",
                      "type": "string"
                    }
                  },
                  "required": [
                    "uri"
                  ],
                  "additionalProperties": {}
                }
              },
              "additionalProperties": {}
            }
          },
          "notificationEndpointEnabled": {
            "description": "Whether the OID4VCI notification endpoint is exposed for this issuance configuration.",
            "type": "boolean"
          },
          "credentialResponseEncryption": {
            "description": "Enable encrypted credential responses.",
            "type": "boolean"
          },
          "credentialRequestEncryption": {
            "description": "Require encrypted credential requests.",
            "type": "boolean"
          },
          "txCodeMaxAttempts": {
            "description": "Maximum verification attempts for transaction codes. Null resets to defaults.",
            "anyOf": [
              {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "authorizationServers"
        ],
        "additionalProperties": false,
        "title": "IssuanceConfig"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/IssuancePolicyConfigFile.schema.json",
    "title": "IssuancePolicyConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/IssuancePolicyConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CreateIssuancePolicyDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CreateIssuancePolicyDto": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "maxLength": 255,
            "pattern": "^[A-Za-z0-9._-]+$",
            "description": "Unique identifier of the issuance policy in the tenant."
          },
          "oid": {
            "type": "string",
            "maxLength": 255,
            "pattern": "^[0-2](\\.(0|[1-9]\\d*))+$",
            "description": "Object identifier of the published policy. Every credential issued under the policy carries it as `credential_policy_oid`."
          },
          "description": {
            "anyOf": [
              {
                "type": "string",
                "minLength": 1,
                "maxLength": 1000
              },
              {
                "type": "null"
              }
            ],
            "description": "Optional description of the policy."
          },
          "rules": {
            "type": "object",
            "properties": {
              "requiredPresentationConfigId": {
                "description": "Presentation configuration (and with it the DCQL query) the wallet must complete before issuance. A credential configuration under this policy must list it as an `openid4vp_presentation` step in `iaeActions`.",
                "type": "string",
                "minLength": 1,
                "maxLength": 255
              },
              "walletAttestationRequired": {
                "description": "Require a wallet attestation. The issuance configuration must then require one (`walletAttestationRequired`) at the issuance level and at every enabled authorization server, and may not offer an external authorization server, where EUDIPLO cannot require it.",
                "type": "boolean"
              },
              "acceptedWalletProviderTrustListIds": {
                "description": "Managed trust lists (by ID) of the wallet providers whose attestations are accepted. The wallet provider trust lists of the issuance configuration and of every enabled authorization server must be a non-empty subset of them.",
                "minItems": 1,
                "maxItems": 50,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 255
                }
              },
              "keyAttestationRequired": {
                "description": "Require a key attestation for the holder key. A credential configuration under this policy must set `config.keyAttestationsRequired`.",
                "type": "boolean"
              },
              "acceptedKeyStorageLevels": {
                "description": "Accepted key storage levels, for example `iso_18045_high`. A credential configuration under this policy must require key attestations whose `key_storage` is a non-empty subset of them.",
                "minItems": 1,
                "maxItems": 50,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 255
                }
              },
              "maxCredentialLifetimeSeconds": {
                "description": "Longest credential lifetime in seconds. A credential configuration under this policy must set `lifeTime` to at most this value.",
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              "statusManagementRequired": {
                "description": "Require status management. A credential configuration under this policy must set `statusManagement: true`.",
                "type": "boolean"
              },
              "issuanceMode": {
                "description": "How credentials are issued: `immediate` refuses a credential request whose attribute provider defers issuance; `deferred` requires an attribute provider, which decides when the credential is ready; `deferred-with-approval` is reserved for an approval step and cannot be referenced by a credential configuration yet.",
                "type": "string",
                "enum": [
                  "immediate",
                  "deferred",
                  "deferred-with-approval"
                ]
              }
            },
            "additionalProperties": false,
            "description": "Declarative rules of an issuance policy. Every rule is optional; an absent rule does not restrict anything."
          }
        },
        "required": [
          "id",
          "oid",
          "rules"
        ],
        "additionalProperties": false,
        "title": "CreateIssuancePolicyDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/KeyChainConfigFile.schema.json",
    "title": "KeyChainConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/KeyChainConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ]
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "description": {
            "type": "string"
          },
          "usageType": {
            "type": "string",
            "enum": [
              "access",
              "attestation",
              "trustList",
              "statusList",
              "encrypt"
            ]
          },
          "keySource": {
            "oneOf": [
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "private-jwk"
                  },
                  "jwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string",
                        "description": "Key type (for example EC)."
                      },
                      "x": {
                        "type": "string",
                        "description": "Elliptic curve public x coordinate."
                      },
                      "y": {
                        "type": "string",
                        "description": "Elliptic curve public y coordinate."
                      },
                      "crv": {
                        "type": "string",
                        "description": "Elliptic curve name."
                      },
                      "d": {
                        "type": "string",
                        "description": "Private key value."
                      },
                      "alg": {
                        "description": "Optional algorithm hint.",
                        "type": "string"
                      },
                      "kid": {
                        "description": "Optional key identifier.",
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv",
                      "d"
                    ],
                    "additionalProperties": false
                  },
                  "activeJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string",
                        "description": "Key type (for example EC)."
                      },
                      "x": {
                        "type": "string",
                        "description": "Elliptic curve public x coordinate."
                      },
                      "y": {
                        "type": "string",
                        "description": "Elliptic curve public y coordinate."
                      },
                      "crv": {
                        "type": "string",
                        "description": "Elliptic curve name."
                      },
                      "d": {
                        "type": "string",
                        "description": "Private key value."
                      },
                      "alg": {
                        "description": "Optional algorithm hint.",
                        "type": "string"
                      },
                      "kid": {
                        "description": "Optional key identifier.",
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv",
                      "d"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "type",
                  "jwk"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "external-reference"
                  },
                  "provider": {
                    "type": "string"
                  },
                  "externalKeyId": {
                    "type": "string"
                  },
                  "publicJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string"
                      },
                      "x": {
                        "type": "string"
                      },
                      "y": {
                        "type": "string"
                      },
                      "crv": {
                        "type": "string"
                      },
                      "alg": {
                        "type": "string"
                      },
                      "kid": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv"
                    ],
                    "additionalProperties": false
                  },
                  "activeExternalKeyId": {
                    "type": "string"
                  },
                  "activePublicJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string"
                      },
                      "x": {
                        "type": "string"
                      },
                      "y": {
                        "type": "string"
                      },
                      "crv": {
                        "type": "string"
                      },
                      "alg": {
                        "type": "string"
                      },
                      "kid": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "type",
                  "provider",
                  "externalKeyId",
                  "publicJwk"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "required"
                  },
                  "publicJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string"
                      },
                      "x": {
                        "type": "string"
                      },
                      "y": {
                        "type": "string"
                      },
                      "crv": {
                        "type": "string"
                      },
                      "alg": {
                        "type": "string"
                      },
                      "kid": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "type"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "regenerate"
                  },
                  "keyChainType": {
                    "type": "string",
                    "enum": [
                      "standalone",
                      "internalChain"
                    ]
                  }
                },
                "required": [
                  "type"
                ],
                "additionalProperties": false
              }
            ]
          },
          "crt": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "activeCertificate": {
            "description": "Active certificate for an internal key chain.",
            "type": "string"
          },
          "kmsProvider": {
            "type": "string"
          },
          "rotationPolicy": {
            "type": "object",
            "properties": {
              "enabled": {
                "type": "boolean"
              },
              "intervalDays": {
                "anyOf": [
                  {
                    "type": "number",
                    "minimum": 1,
                    "maximum": 3650
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "certValidityDays": {
                "anyOf": [
                  {
                    "type": "number",
                    "minimum": 1,
                    "maximum": 3650
                  },
                  {
                    "type": "null"
                  }
                ]
              }
            },
            "required": [
              "enabled"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "usageType",
          "keySource"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "$schema",
      "metadata",
      "spec"
    ],
    "additionalProperties": false
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/KeyChainDefaultsConfigFile.schema.json",
    "title": "KeyChainDefaultsConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/KeyChainDefaultsConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ]
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "type": "object",
        "properties": {
          "access": {
            "description": "ID of the access key chain used where no configuration names one: presentation requests of configurations without accessKeyChainId and the signed issuer metadata. Without it, EUDIPLO picks one of the tenant's access key chains by rule.",
            "type": "string",
            "minLength": 1
          }
        },
        "additionalProperties": false,
        "description": "The tenant's key chain per usage type, used where no configuration names one. A usage type without an entry uses a key chain picked by rule."
      }
    },
    "required": [
      "$schema",
      "metadata",
      "spec"
    ],
    "additionalProperties": false
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/KmsConfigFile.schema.json",
    "title": "KmsConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/KmsConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "$ref": "#/$defs/KmsConfigDto"
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "KmsConfigDto": {
        "type": "object",
        "properties": {
          "defaultProvider": {
            "description": "ID of the default KMS provider. Defaults to \"db\" if not set.",
            "examples": [
              "main-vault"
            ],
            "anyOf": [
              {
                "type": "string",
                "minLength": 1
              },
              {
                "type": "string",
                "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
              }
            ]
          },
          "providers": {
            "type": "array",
            "items": {
              "oneOf": [
                {
                  "type": "object",
                  "properties": {
                    "id": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Unique identifier for this provider instance. Used when generating keys to specify which provider to use.",
                      "examples": [
                        "main-vault"
                      ]
                    },
                    "type": {
                      "type": "string",
                      "const": "db",
                      "description": "Type of the KMS provider.",
                      "examples": [
                        "db"
                      ]
                    },
                    "description": {
                      "description": "Human-readable description of this provider instance.",
                      "examples": [
                        "Production HashiCorp Vault for signing keys"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    }
                  },
                  "required": [
                    "id",
                    "type"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "id": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Unique identifier for this provider instance. Used when generating keys to specify which provider to use.",
                      "examples": [
                        "main-vault"
                      ]
                    },
                    "type": {
                      "type": "string",
                      "const": "vault",
                      "description": "Type of the KMS provider.",
                      "examples": [
                        "vault"
                      ]
                    },
                    "description": {
                      "description": "Human-readable description of this provider instance.",
                      "examples": [
                        "Production HashiCorp Vault for signing keys"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "vaultUrl": {
                      "anyOf": [
                        {
                          "type": "string",
                          "format": "uri"
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "URL of the HashiCorp Vault instance. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${VAULT_URL}"
                      ]
                    },
                    "vaultToken": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Authentication token for HashiCorp Vault. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${VAULT_TOKEN}"
                      ]
                    }
                  },
                  "required": [
                    "id",
                    "type",
                    "vaultUrl",
                    "vaultToken"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "id": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Unique identifier for this provider instance. Used when generating keys to specify which provider to use.",
                      "examples": [
                        "main-vault"
                      ]
                    },
                    "type": {
                      "type": "string",
                      "const": "aws-kms",
                      "description": "Type of the KMS provider.",
                      "examples": [
                        "aws-kms"
                      ]
                    },
                    "description": {
                      "description": "Human-readable description of this provider instance.",
                      "examples": [
                        "Production HashiCorp Vault for signing keys"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "region": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "AWS region for KMS. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${AWS_REGION}"
                      ]
                    },
                    "accessKeyId": {
                      "description": "AWS access key ID. Optional — uses SDK credential chain if not provided. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${AWS_ACCESS_KEY_ID}"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "secretAccessKey": {
                      "description": "AWS secret access key. Optional — uses SDK credential chain if not provided. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${AWS_SECRET_ACCESS_KEY}"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    }
                  },
                  "required": [
                    "id",
                    "type",
                    "region"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "id": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Unique identifier for this provider instance. Used when generating keys to specify which provider to use.",
                      "examples": [
                        "main-vault"
                      ]
                    },
                    "type": {
                      "type": "string",
                      "const": "pkcs11",
                      "description": "Type of the KMS provider.",
                      "examples": [
                        "pkcs11"
                      ]
                    },
                    "description": {
                      "description": "Human-readable description of this provider instance.",
                      "examples": [
                        "Production HashiCorp Vault for signing keys"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "library": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Absolute path to the PKCS#11 module library (.so/.dll/.dylib). Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${PKCS11_LIBRARY}"
                      ]
                    },
                    "slot": {
                      "description": "Slot selection. Either the numeric slot index (as a string for ENV interpolation, or a number) or the token label. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${PKCS11_SLOT}"
                      ],
                      "type": [
                        "number",
                        "string"
                      ]
                    },
                    "pin": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "User PIN used for C_Login. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${PKCS11_PIN}"
                      ]
                    },
                    "readOnly": {
                      "description": "Open the PKCS#11 session in read-only mode. Defaults to false.",
                      "examples": [
                        false
                      ],
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "id",
                    "type",
                    "library",
                    "slot",
                    "pin"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "id": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Unique identifier for this provider instance. Used when generating keys to specify which provider to use.",
                      "examples": [
                        "main-vault"
                      ]
                    },
                    "type": {
                      "type": "string",
                      "const": "http",
                      "description": "Type of the KMS provider.",
                      "examples": [
                        "http"
                      ]
                    },
                    "description": {
                      "description": "Human-readable description of this provider instance.",
                      "examples": [
                        "Production HashiCorp Vault for signing keys"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "baseUrl": {
                      "anyOf": [
                        {
                          "type": "string",
                          "format": "uri"
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Base URL of the remote KMS microservice (no trailing slash). Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${KMS_SERVICE_URL}"
                      ]
                    },
                    "auth": {
                      "description": "Authentication method for the remote KMS service. Supports bearer token, OAuth 2.0 client credentials, and mutual TLS. Omit (or set type to \"none\") for unauthenticated services.",
                      "oneOf": [
                        {
                          "type": "object",
                          "properties": {
                            "type": {
                              "type": "string",
                              "const": "none",
                              "description": "No authentication — suitable for services on a trusted private network.",
                              "examples": [
                                "none"
                              ]
                            }
                          },
                          "required": [
                            "type"
                          ],
                          "additionalProperties": false
                        },
                        {
                          "type": "object",
                          "properties": {
                            "type": {
                              "type": "string",
                              "const": "bearer",
                              "description": "Static Bearer token sent as Authorization: Bearer <token>.",
                              "examples": [
                                "bearer"
                              ]
                            },
                            "token": {
                              "anyOf": [
                                {
                                  "type": "string",
                                  "minLength": 1
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ],
                              "description": "Bearer token value. Supports ${ENV_VAR} placeholders.",
                              "examples": [
                                "${KMS_API_KEY}"
                              ]
                            }
                          },
                          "required": [
                            "type",
                            "token"
                          ],
                          "additionalProperties": false
                        },
                        {
                          "type": "object",
                          "properties": {
                            "type": {
                              "type": "string",
                              "const": "oauth2-client-credentials",
                              "description": "OAuth 2.0 Client Credentials — EUDIPLO fetches and caches short-lived tokens.",
                              "examples": [
                                "oauth2-client-credentials"
                              ]
                            },
                            "tokenUrl": {
                              "anyOf": [
                                {
                                  "type": "string",
                                  "format": "uri"
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ],
                              "description": "Token endpoint URL (e.g. Keycloak, Entra ID). Supports ${ENV_VAR} placeholders.",
                              "examples": [
                                "${IAM_TOKEN_URL}"
                              ]
                            },
                            "clientId": {
                              "anyOf": [
                                {
                                  "type": "string",
                                  "minLength": 1
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ],
                              "description": "OAuth 2.0 client ID. Supports ${ENV_VAR} placeholders.",
                              "examples": [
                                "${KMS_CLIENT_ID}"
                              ]
                            },
                            "clientSecret": {
                              "anyOf": [
                                {
                                  "type": "string",
                                  "minLength": 1
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ],
                              "description": "OAuth 2.0 client secret. Supports ${ENV_VAR} placeholders.",
                              "examples": [
                                "${KMS_CLIENT_SECRET}"
                              ]
                            },
                            "scope": {
                              "description": "Space-separated list of OAuth 2.0 scopes to request. Optional.",
                              "examples": [
                                "kms:sign kms:admin"
                              ],
                              "anyOf": [
                                {
                                  "type": "string",
                                  "minLength": 1
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ]
                            }
                          },
                          "required": [
                            "type",
                            "tokenUrl",
                            "clientId",
                            "clientSecret"
                          ],
                          "additionalProperties": false
                        },
                        {
                          "type": "object",
                          "properties": {
                            "type": {
                              "type": "string",
                              "const": "mtls",
                              "description": "Mutual TLS — EUDIPLO presents a client certificate on every connection.",
                              "examples": [
                                "mtls"
                              ]
                            },
                            "certFile": {
                              "anyOf": [
                                {
                                  "type": "string",
                                  "minLength": 1
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ],
                              "description": "Absolute path to the PEM-encoded client certificate file. Supports ${ENV_VAR} placeholders.",
                              "examples": [
                                "/etc/certs/eudiplo.crt"
                              ]
                            },
                            "keyFile": {
                              "anyOf": [
                                {
                                  "type": "string",
                                  "minLength": 1
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ],
                              "description": "Absolute path to the PEM-encoded private key file for the client certificate. Supports ${ENV_VAR} placeholders.",
                              "examples": [
                                "/etc/certs/eudiplo.key"
                              ]
                            },
                            "caFile": {
                              "description": "Absolute path to the PEM-encoded CA bundle to trust for the remote server's certificate. Omit to use the system CA store.",
                              "examples": [
                                "/etc/certs/ca.crt"
                              ],
                              "anyOf": [
                                {
                                  "type": "string",
                                  "minLength": 1
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ]
                            }
                          },
                          "required": [
                            "type",
                            "certFile",
                            "keyFile"
                          ],
                          "additionalProperties": false
                        }
                      ]
                    },
                    "keysPath": {
                      "description": "Path prefix for key endpoints on the remote service. Defaults to /keys.",
                      "examples": [
                        "/v1/keys"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "healthPath": {
                      "description": "Path for the health check endpoint on the remote service. Defaults to /health.",
                      "examples": [
                        "/health"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "canImport": {
                      "description": "Whether the remote service supports key import via POST {keysPath}/{kid}/import. Defaults to false.",
                      "examples": [
                        false
                      ],
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "id",
                    "type",
                    "baseUrl"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "id": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Unique identifier for this provider instance. Used when generating keys to specify which provider to use.",
                      "examples": [
                        "main-vault"
                      ]
                    },
                    "type": {
                      "type": "string",
                      "const": "csc",
                      "description": "Type of the KMS provider.",
                      "examples": [
                        "csc"
                      ]
                    },
                    "description": {
                      "description": "Human-readable description of this provider instance.",
                      "examples": [
                        "Production HashiCorp Vault for signing keys"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "baseUrl": {
                      "anyOf": [
                        {
                          "type": "string",
                          "format": "uri"
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Base URL of the CSC service (without trailing slash). Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${CSC_URL}"
                      ]
                    },
                    "tokenUrl": {
                      "anyOf": [
                        {
                          "type": "string",
                          "format": "uri"
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "OAuth2 token endpoint URL for client-credentials flow. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${CSC_TOKEN_URL}"
                      ]
                    },
                    "clientId": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "OAuth2 client ID. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${CSC_CLIENT_ID}"
                      ]
                    },
                    "clientSecret": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "OAuth2 client secret. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${CSC_CLIENT_SECRET}"
                      ]
                    },
                    "scope": {
                      "description": "OAuth2 scope to request during token acquisition.",
                      "examples": [
                        "service"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "credentialId": {
                      "description": "Default CSC credential ID. If omitted, the adapter calls credentials/list and picks the first entry.",
                      "examples": [
                        "[INTESIQCSEALEC]_SEAL_351_SIGN_1781018892758"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "userId": {
                      "description": "Optional CSC user ID used in credentials/list requests.",
                      "examples": [
                        "eudiplo_user"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "apiPath": {
                      "description": "CSC API path prefix appended to baseUrl. Defaults to /csc/v2.",
                      "examples": [
                        "/csc/v2"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "hashAlgorithmOid": {
                      "description": "Hash algorithm OID for signatures/signHash and credentials/authorize. Defaults to SHA-256 OID.",
                      "examples": [
                        "2.16.840.1.101.3.4.2.1"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "signAlgorithmOid": {
                      "description": "Signature algorithm OID for signatures/signHash. Defaults to ecdsa-with-SHA256 OID.",
                      "examples": [
                        "1.2.840.10045.4.3.2"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "sad": {
                      "description": "Static SAD token. If set, the adapter sends it directly in signatures/signHash requests.",
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "useAuthorizeEndpoint": {
                      "description": "When true and no static SAD is provided, the adapter calls credentials/authorize to obtain SAD before signatures/signHash.",
                      "examples": [
                        false
                      ],
                      "type": "boolean"
                    },
                    "authorizeAuthData": {
                      "description": "Optional authData array passed to credentials/authorize (e.g., PIN/OTP factors).",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "id": {
                            "anyOf": [
                              {
                                "type": "string",
                                "minLength": 1
                              },
                              {
                                "type": "string",
                                "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                              }
                            ],
                            "description": "Authentication factor identifier expected by the CSC provider (e.g., PIN, OTP).",
                            "examples": [
                              "PIN"
                            ]
                          },
                          "value": {
                            "anyOf": [
                              {
                                "type": "string",
                                "minLength": 1
                              },
                              {
                                "type": "string",
                                "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                              }
                            ],
                            "description": "Authentication factor value sent to CSC credentials/authorize.",
                            "examples": [
                              "123456"
                            ]
                          }
                        },
                        "required": [
                          "id",
                          "value"
                        ],
                        "additionalProperties": false
                      }
                    }
                  },
                  "required": [
                    "id",
                    "type",
                    "baseUrl",
                    "tokenUrl",
                    "clientId",
                    "clientSecret"
                  ],
                  "additionalProperties": false
                }
              ]
            },
            "description": "List of KMS provider configurations. Each provider must have a unique id and a type.",
            "examples": [
              [
                {
                  "id": "db",
                  "type": "db",
                  "description": "Default database provider"
                },
                {
                  "id": "main-vault",
                  "type": "vault",
                  "description": "Production Vault",
                  "vaultUrl": "${VAULT_URL}",
                  "vaultToken": "${VAULT_TOKEN}"
                },
                {
                  "id": "aws",
                  "type": "aws-kms",
                  "description": "AWS KMS",
                  "region": "${AWS_REGION}"
                }
              ]
            ]
          }
        },
        "required": [
          "providers"
        ],
        "additionalProperties": false,
        "title": "KmsConfigDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/PresentationConfigFile.schema.json",
    "title": "PresentationConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/PresentationConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/PresentationConfigCreateDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "PresentationConfigCreateDto": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Presentation configuration identifier."
          },
          "description": {
            "description": "Optional presentation configuration description.",
            "type": [
              "string",
              "null"
            ]
          },
          "lifeTime": {
            "description": "Presentation request lifetime in seconds.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "skewSeconds": {
            "description": "Clock skew tolerance in seconds.",
            "type": "integer",
            "minimum": 0,
            "maximum": 9007199254740991
          },
          "statusCheckMode": {
            "description": "Revocation/status check mode.",
            "type": "string",
            "enum": [
              "strict",
              "best_effort",
              "disabled"
            ]
          },
          "dcql_query": {
            "type": "object",
            "properties": {
              "credentials": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "oneOf": [
                    {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "minLength": 1,
                          "pattern": "^[A-Za-z0-9_-]+$",
                          "description": "Credential query identifier."
                        },
                        "multiple": {
                          "description": "Allow multiple matching credentials.",
                          "type": "boolean"
                        },
                        "claim_sets": {
                          "description": "Optional claim set constraints.",
                          "type": "array",
                          "items": {
                            "type": "array",
                            "items": {
                              "type": "string"
                            }
                          }
                        },
                        "trusted_authorities": {
                          "description": "Optional trusted authority constraints.",
                          "type": "array",
                          "items": {
                            "oneOf": [
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "etsi_tl",
                                    "description": "Trusted authority type discriminator for ETSI trust lists."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "object",
                                      "properties": {
                                        "trustListId": {
                                          "description": "Optional trust list id reference.",
                                          "type": "string"
                                        },
                                        "url": {
                                          "description": "Optional trust list URL reference.",
                                          "anyOf": [
                                            {
                                              "type": "string",
                                              "format": "uri"
                                            },
                                            {
                                              "type": "string",
                                              "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                            }
                                          ]
                                        },
                                        "verifierKey": {
                                          "description": "Optional verifier key material.",
                                          "type": "object",
                                          "propertyNames": {
                                            "type": "string"
                                          },
                                          "additionalProperties": {}
                                        },
                                        "verifierX509Der": {
                                          "description": "Optional verifier certificate in DER/base64 form.",
                                          "type": "string"
                                        }
                                      },
                                      "additionalProperties": false
                                    },
                                    "description": "Trust list references for ETSI TL verification."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "openid_federation",
                                    "description": "Trusted authority type discriminator for OpenID Federation."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "string"
                                    },
                                    "description": "OpenID Federation authority identifiers."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              }
                            ]
                          }
                        },
                        "format": {
                          "type": "string",
                          "const": "dc+sd-jwt",
                          "description": "Credential format discriminator."
                        },
                        "meta": {
                          "type": "object",
                          "properties": {
                            "vct_values": {
                              "minItems": 1,
                              "type": "array",
                              "items": {
                                "type": "string"
                              },
                              "description": "Accepted VCT values."
                            }
                          },
                          "required": [
                            "vct_values"
                          ],
                          "additionalProperties": false
                        },
                        "claims": {
                          "description": "Optional claim-level constraints.",
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "id": {
                                "description": "Optional claim query id.",
                                "type": "string"
                              },
                              "path": {
                                "type": "array",
                                "items": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "description": "Path to the claim value in presented credentials."
                              },
                              "values": {
                                "description": "Optional allowed values for the claim.",
                                "type": "array",
                                "items": {
                                  "type": "string"
                                }
                              }
                            },
                            "required": [
                              "path"
                            ],
                            "additionalProperties": false
                          }
                        }
                      },
                      "required": [
                        "id",
                        "format",
                        "meta"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "minLength": 1,
                          "pattern": "^[A-Za-z0-9_-]+$",
                          "description": "Credential query identifier."
                        },
                        "multiple": {
                          "description": "Allow multiple matching credentials.",
                          "type": "boolean"
                        },
                        "claim_sets": {
                          "description": "Optional claim set constraints.",
                          "type": "array",
                          "items": {
                            "type": "array",
                            "items": {
                              "type": "string"
                            }
                          }
                        },
                        "trusted_authorities": {
                          "description": "Optional trusted authority constraints.",
                          "type": "array",
                          "items": {
                            "oneOf": [
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "etsi_tl",
                                    "description": "Trusted authority type discriminator for ETSI trust lists."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "object",
                                      "properties": {
                                        "trustListId": {
                                          "description": "Optional trust list id reference.",
                                          "type": "string"
                                        },
                                        "url": {
                                          "description": "Optional trust list URL reference.",
                                          "anyOf": [
                                            {
                                              "type": "string",
                                              "format": "uri"
                                            },
                                            {
                                              "type": "string",
                                              "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                            }
                                          ]
                                        },
                                        "verifierKey": {
                                          "description": "Optional verifier key material.",
                                          "type": "object",
                                          "propertyNames": {
                                            "type": "string"
                                          },
                                          "additionalProperties": {}
                                        },
                                        "verifierX509Der": {
                                          "description": "Optional verifier certificate in DER/base64 form.",
                                          "type": "string"
                                        }
                                      },
                                      "additionalProperties": false
                                    },
                                    "description": "Trust list references for ETSI TL verification."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "openid_federation",
                                    "description": "Trusted authority type discriminator for OpenID Federation."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "string"
                                    },
                                    "description": "OpenID Federation authority identifiers."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              }
                            ]
                          }
                        },
                        "format": {
                          "type": "string",
                          "const": "mso_mdoc",
                          "description": "Credential format discriminator."
                        },
                        "meta": {
                          "type": "object",
                          "properties": {
                            "doctype_value": {
                              "type": "string",
                              "minLength": 1,
                              "description": "Expected mDoc doctype value."
                            }
                          },
                          "required": [
                            "doctype_value"
                          ],
                          "additionalProperties": false
                        },
                        "claims": {
                          "description": "Optional mDoc claim-level constraints.",
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "id": {
                                "description": "Optional claim query id.",
                                "type": "string"
                              },
                              "path": {
                                "type": "array",
                                "items": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "description": "Path to the claim value in presented credentials."
                              },
                              "values": {
                                "description": "Optional allowed values for the claim.",
                                "type": "array",
                                "items": {
                                  "type": "string"
                                }
                              },
                              "intent_to_retain": {
                                "description": "Whether relying party intends to retain the claim.",
                                "type": "boolean"
                              }
                            },
                            "required": [
                              "path"
                            ],
                            "additionalProperties": false
                          }
                        }
                      },
                      "required": [
                        "id",
                        "format",
                        "meta"
                      ],
                      "additionalProperties": false
                    }
                  ]
                },
                "description": "Credential queries requested by the verifier."
              },
              "credential_sets": {
                "description": "Optional higher-level credential set requirements.",
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "options": {
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "minItems": 1,
                        "type": "array",
                        "items": {
                          "type": "string"
                        }
                      },
                      "description": "Alternative credential query id combinations."
                    },
                    "required": {
                      "description": "Whether this credential set is mandatory.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "options"
                  ],
                  "additionalProperties": false
                }
              }
            },
            "required": [
              "credentials"
            ],
            "additionalProperties": false,
            "description": "DCQL query defining requested credentials and claims."
          },
          "transaction_data": {
            "description": "Optional transaction data descriptors.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "description": "Transaction data type identifier."
                    },
                    "credential_ids": {
                      "type": "array",
                      "items": {
                        "type": "string"
                      },
                      "description": "Credential query ids this transaction data applies to."
                    },
                    "payload": {
                      "description": "Transaction details. Required for TS12 SCA transaction data."
                    }
                  },
                  "required": [
                    "type",
                    "credential_ids"
                  ],
                  "additionalProperties": {}
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "registration_cert": {
            "description": "Optional registration certificate request settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string"
                  },
                  "body": {
                    "type": "object",
                    "properties": {
                      "privacy_policy": {
                        "type": "string"
                      },
                      "support_uri": {
                        "type": "string"
                      },
                      "intermediary": {
                        "type": "string"
                      },
                      "purpose": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "properties": {
                            "lang": {
                              "type": "string"
                            },
                            "content": {
                              "type": "string"
                            }
                          },
                          "required": [
                            "lang",
                            "content"
                          ],
                          "additionalProperties": false
                        }
                      },
                      "credentials": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "propertyNames": {
                            "type": "string"
                          },
                          "additionalProperties": {}
                        }
                      },
                      "provided_attestations": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "propertyNames": {
                            "type": "string"
                          },
                          "additionalProperties": {}
                        }
                      }
                    },
                    "additionalProperties": false
                  },
                  "jwt": {
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "registrationCertImportJwt": {
            "description": "Optional imported registration certificate JWT.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertImportId": {
            "description": "Optional registrar-side registration certificate id.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodyPrivacyPolicy": {
            "description": "Optional registration certificate privacy policy URI.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodySupportUri": {
            "description": "Optional registration certificate support URI.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodyIntermediary": {
            "description": "Optional registration certificate intermediary.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodyPurpose": {
            "description": "Optional registration certificate purpose entries.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "lang": {
                      "type": "string"
                    },
                    "content": {
                      "type": "string"
                    }
                  },
                  "additionalProperties": false
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "webhookEndpointId": {
            "description": "Optional webhook endpoint id for presentation callbacks.",
            "type": [
              "string",
              "null"
            ]
          },
          "attached": {
            "description": "Optional attachments included with presentation requests.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "format": {
                      "type": "string",
                      "description": "Attachment format identifier."
                    },
                    "data": {
                      "description": "Attachment payload."
                    },
                    "credential_ids": {
                      "description": "Optional credential query ids bound to this attachment.",
                      "type": "array",
                      "items": {
                        "type": "string"
                      }
                    }
                  },
                  "required": [
                    "format",
                    "data"
                  ],
                  "additionalProperties": false
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "redirectUri": {
            "description": "Optional redirect URI after presentation completion.",
            "type": [
              "string",
              "null"
            ]
          },
          "accessKeyChainId": {
            "description": "Optional key chain id for access token/auth operations.",
            "type": [
              "string",
              "null"
            ]
          },
          "readerAuth": {
            "description": "Whether reader authentication is required for mDoc requests.",
            "type": [
              "boolean",
              "null"
            ]
          }
        },
        "required": [
          "id",
          "dcql_query"
        ],
        "additionalProperties": false,
        "title": "PresentationConfigCreateDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/RegistrarConfigFile.schema.json",
    "title": "RegistrarConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/RegistrarConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "$ref": "#/$defs/CreateRegistrarConfigDto"
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CreateRegistrarConfigDto": {
        "type": "object",
        "properties": {
          "registrarUrl": {
            "type": "string",
            "format": "uri",
            "description": "Base URL of the registrar service."
          },
          "oidcUrl": {
            "type": "string",
            "format": "uri",
            "description": "OIDC discovery or issuer URL used for authentication."
          },
          "clientId": {
            "type": "string",
            "minLength": 1,
            "description": "OAuth client ID used against the registrar."
          },
          "clientSecret": {
            "description": "Optional OAuth client secret for registrar authentication.",
            "type": "string",
            "minLength": 1
          },
          "username": {
            "type": "string",
            "minLength": 1,
            "description": "Username used for registrar authentication."
          },
          "password": {
            "type": "string",
            "minLength": 1,
            "description": "Password used for registrar authentication."
          },
          "registrationCertificateDefaults": {
            "description": "Optional default registration certificate values.",
            "anyOf": [
              {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {}
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "registrarUrl",
          "oidcUrl",
          "clientId",
          "username",
          "password"
        ],
        "additionalProperties": false,
        "title": "CreateRegistrarConfigDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/StatusListConfigFile.schema.json",
    "title": "StatusListConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/StatusListConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/StatusListImportDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "StatusListImportDto": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Status list identifier."
          },
          "credentialConfigurationId": {
            "description": "Optional credential configuration binding. Null means shared list.",
            "anyOf": [
              {
                "type": "string",
                "minLength": 1
              },
              {
                "type": "null"
              }
            ]
          },
          "keyChainId": {
            "description": "Optional key chain used for signing this status list.",
            "type": "string",
            "minLength": 1
          },
          "capacity": {
            "description": "Optional list capacity override.",
            "type": "integer",
            "minimum": 100,
            "maximum": 9007199254740991
          },
          "bits": {
            "description": "Optional bits-per-status override.",
            "anyOf": [
              {
                "type": "number",
                "const": 1
              },
              {
                "type": "number",
                "const": 2
              },
              {
                "type": "number",
                "const": 4
              },
              {
                "type": "number",
                "const": 8
              }
            ]
          }
        },
        "required": [
          "id"
        ],
        "additionalProperties": false,
        "title": "StatusListImportDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/TenantConfigFile.schema.json",
    "title": "TenantConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/TenantConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ]
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "type": "object",
        "properties": {
          "name": {
            "default": "EUDIPLO",
            "description": "Display name of the tenant.",
            "type": "string",
            "minLength": 1
          },
          "description": {
            "description": "Optional tenant description.",
            "type": "string",
            "minLength": 1
          },
          "sessionConfig": {
            "description": "Optional tenant-specific session storage configuration.",
            "type": "object",
            "properties": {
              "ttlSeconds": {
                "description": "Session time-to-live in seconds.",
                "type": "integer",
                "minimum": 60,
                "maximum": 9007199254740991
              },
              "cleanupMode": {
                "description": "Whether to fully delete or anonymize expired sessions.",
                "type": "string",
                "enum": [
                  "full",
                  "anonymize"
                ]
              }
            },
            "additionalProperties": false
          },
          "statusListConfig": {
            "description": "Optional tenant-specific status list defaults.",
            "type": "object",
            "properties": {
              "capacity": {
                "description": "Default status list capacity.",
                "type": "integer",
                "minimum": 100,
                "maximum": 9007199254740991
              },
              "bits": {
                "description": "Bits-per-status setting (1, 2, 4, or 8).",
                "anyOf": [
                  {
                    "type": "number",
                    "const": 1
                  },
                  {
                    "type": "number",
                    "const": 2
                  },
                  {
                    "type": "number",
                    "const": 4
                  },
                  {
                    "type": "number",
                    "const": 8
                  }
                ]
              },
              "ttl": {
                "description": "JWT TTL for status list tokens in seconds.",
                "type": "integer",
                "minimum": 60,
                "maximum": 9007199254740991
              },
              "immediateUpdate": {
                "description": "Regenerate status list JWTs immediately after status updates.",
                "type": "boolean"
              },
              "enableAggregation": {
                "description": "Include aggregation_uri in generated status list JWTs.",
                "type": "boolean"
              }
            },
            "additionalProperties": false
          }
        },
        "required": [
          "name"
        ],
        "additionalProperties": false,
        "description": "Payload used when importing tenant metadata from config files."
      }
    },
    "required": [
      "$schema",
      "metadata",
      "spec"
    ],
    "additionalProperties": false
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/TrustListConfigFile.schema.json",
    "title": "TrustListConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/TrustListConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/TrustListCreateDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "TrustListCreateDto": {
        "type": "object",
        "properties": {
          "id": {
            "description": "Optional trust list id. If omitted, one may be generated.",
            "type": "string",
            "minLength": 1
          },
          "description": {
            "description": "Optional trust list description.",
            "type": "string"
          },
          "keyChainId": {
            "description": "Optional key chain id used to sign trust list payloads.",
            "type": "string",
            "minLength": 1
          },
          "entities": {
            "minItems": 1,
            "type": "array",
            "items": {
              "oneOf": [
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "internal",
                      "description": "Use locally managed key chains for trust material."
                    },
                    "issuerKeyChainId": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Key chain id for issuer certificate material."
                    },
                    "revocationKeyChainId": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Key chain id for revocation/status list certificate material."
                    },
                    "providerType": {
                      "description": "Provider role; defaults to attestation-provider.",
                      "type": "string",
                      "enum": [
                        "attestation-provider",
                        "wallet-provider"
                      ]
                    },
                    "info": {
                      "type": "object",
                      "properties": {
                        "name": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Display name of the trusted entity."
                        },
                        "lang": {
                          "description": "Optional language tag for entity info.",
                          "type": "string"
                        },
                        "locale": {
                          "description": "Optional locale identifier.",
                          "type": "string"
                        },
                        "uri": {
                          "description": "Optional entity URI.",
                          "type": "string"
                        },
                        "country": {
                          "description": "Optional country name or code.",
                          "type": "string"
                        },
                        "locality": {
                          "description": "Optional locality or city.",
                          "type": "string"
                        },
                        "postalCode": {
                          "description": "Optional postal code.",
                          "type": "string"
                        },
                        "streetAddress": {
                          "description": "Optional street address.",
                          "type": "string"
                        },
                        "contactUri": {
                          "description": "Optional contact URI for the entity.",
                          "type": "string"
                        }
                      },
                      "required": [
                        "name"
                      ],
                      "additionalProperties": false,
                      "description": "Entity metadata."
                    }
                  },
                  "required": [
                    "type",
                    "issuerKeyChainId",
                    "revocationKeyChainId",
                    "info"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "external",
                      "description": "Provide external PEM certificates directly."
                    },
                    "issuerCertPem": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Issuer certificate in PEM format."
                    },
                    "revocationCertPem": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Revocation/status certificate in PEM format."
                    },
                    "providerType": {
                      "description": "Provider role; defaults to attestation-provider.",
                      "type": "string",
                      "enum": [
                        "attestation-provider",
                        "wallet-provider"
                      ]
                    },
                    "info": {
                      "type": "object",
                      "properties": {
                        "name": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Display name of the trusted entity."
                        },
                        "lang": {
                          "description": "Optional language tag for entity info.",
                          "type": "string"
                        },
                        "locale": {
                          "description": "Optional locale identifier.",
                          "type": "string"
                        },
                        "uri": {
                          "description": "Optional entity URI.",
                          "type": "string"
                        },
                        "country": {
                          "description": "Optional country name or code.",
                          "type": "string"
                        },
                        "locality": {
                          "description": "Optional locality or city.",
                          "type": "string"
                        },
                        "postalCode": {
                          "description": "Optional postal code.",
                          "type": "string"
                        },
                        "streetAddress": {
                          "description": "Optional street address.",
                          "type": "string"
                        },
                        "contactUri": {
                          "description": "Optional contact URI for the entity.",
                          "type": "string"
                        }
                      },
                      "required": [
                        "name"
                      ],
                      "additionalProperties": false,
                      "description": "Entity metadata."
                    }
                  },
                  "required": [
                    "type",
                    "issuerCertPem",
                    "revocationCertPem",
                    "info"
                  ],
                  "additionalProperties": false
                }
              ]
            },
            "description": "One or more entities included in this trust list."
          },
          "data": {
            "description": "Optional additional custom payload data.",
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {}
          }
        },
        "required": [
          "entities"
        ],
        "additionalProperties": false,
        "title": "TrustListCreateDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v1/WebhookEndpointConfigFile.schema.json",
    "title": "WebhookEndpointConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v1/WebhookEndpointConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CreateWebhookEndpointDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CreateWebhookEndpointDto": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Unique webhook endpoint identifier."
          },
          "name": {
            "type": "string",
            "minLength": 1,
            "description": "Display name of the webhook endpoint."
          },
          "description": {
            "anyOf": [
              {
                "type": "string",
                "minLength": 1
              },
              {
                "type": "null"
              }
            ],
            "description": "Optional webhook endpoint description."
          },
          "url": {
            "type": "string",
            "format": "uri",
            "description": "Destination URL for webhook delivery."
          },
          "auth": {
            "oneOf": [
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "none",
                    "description": "Disable webhook authentication."
                  }
                },
                "required": [
                  "type"
                ],
                "additionalProperties": false,
                "description": "No webhook authentication variant."
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "apiKey",
                    "description": "Use API key authentication for webhook requests."
                  },
                  "config": {
                    "type": "object",
                    "properties": {
                      "headerName": {
                        "type": "string",
                        "minLength": 1,
                        "description": "HTTP header name for the API key."
                      },
                      "value": {
                        "type": "string",
                        "minLength": 1,
                        "description": "API key value sent with webhook requests."
                      }
                    },
                    "required": [
                      "headerName",
                      "value"
                    ],
                    "additionalProperties": false,
                    "description": "API key webhook authentication settings."
                  }
                },
                "required": [
                  "type",
                  "config"
                ],
                "additionalProperties": false,
                "description": "API key webhook authentication variant."
              }
            ],
            "description": "Authentication configuration applied to outgoing webhook requests."
          }
        },
        "required": [
          "id",
          "name",
          "url",
          "auth"
        ],
        "additionalProperties": false,
        "title": "CreateWebhookEndpointDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v2/ClientConfigFile.schema.json",
    "title": "ClientConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v2/ClientConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CreateClientDto"
          },
          {
            "type": "object",
            "required": [
              "clientId"
            ],
            "properties": {
              "clientId": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CreateClientDto": {
        "type": "object",
        "properties": {
          "clientId": {
            "type": "string",
            "minLength": 1,
            "pattern": "^[A-Za-z0-9._:-]+$",
            "description": "Unique client identifier."
          },
          "secret": {
            "description": "Optional client secret for confidential clients.",
            "type": "string",
            "minLength": 1
          },
          "description": {
            "description": "Optional human-readable client description.",
            "type": "string",
            "minLength": 1
          },
          "roles": {
            "minItems": 1,
            "type": "array",
            "items": {
              "type": "string",
              "enum": [
                "presentation:manage",
                "presentation:request",
                "issuance:manage",
                "issuance:offer",
                "clients:manage",
                "users:manage",
                "tenants:manage",
                "tenant:admin",
                "registrar:manage",
                "audit:read",
                "sessions:read",
                "credentials:status",
                "keys:manage"
              ]
            },
            "description": "Roles assigned to the client. At least one role is required."
          },
          "allowedPresentationConfigs": {
            "description": "Optional allow-list of presentation config ids this client can use.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "allowedIssuanceConfigs": {
            "description": "Optional allow-list of issuance config ids this client can use.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "clientId",
          "roles"
        ],
        "additionalProperties": false,
        "title": "CreateClientDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v2/CredentialConfigFile.schema.json",
    "title": "CredentialConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v2/CredentialConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CredentialConfigCreate"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CredentialConfigCreate": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Credential configuration identifier."
          },
          "description": {
            "description": "Optional description for operators and tooling.",
            "type": [
              "string",
              "null"
            ]
          },
          "config": {
            "type": "object",
            "properties": {
              "format": {
                "type": "string",
                "enum": [
                  "mso_mdoc",
                  "dc+sd-jwt"
                ],
                "description": "Credential format emitted by this configuration."
              },
              "display": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "locale": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Locale tag for the display entry."
                    },
                    "name": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Human-readable field name."
                    },
                    "description": {
                      "description": "Optional field description for this locale.",
                      "type": "string"
                    },
                    "background_color": {
                      "description": "Optional background color for card-style rendering.",
                      "type": "string"
                    },
                    "text_color": {
                      "description": "Optional text color for card-style rendering.",
                      "type": "string"
                    },
                    "background_image": {
                      "description": "Optional background image.",
                      "type": "object",
                      "properties": {
                        "uri": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Image URI."
                        }
                      },
                      "required": [
                        "uri"
                      ],
                      "additionalProperties": false
                    },
                    "logo": {
                      "description": "Optional logo image.",
                      "type": "object",
                      "properties": {
                        "uri": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Image URI."
                        }
                      },
                      "required": [
                        "uri"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "required": [
                    "locale",
                    "name"
                  ],
                  "additionalProperties": false
                },
                "description": "Display metadata shown by wallets."
              },
              "scope": {
                "description": "Optional OAuth scope associated with this credential type.",
                "type": "string"
              },
              "docType": {
                "description": "Optional mDoc document type.",
                "type": "string"
              },
              "keyAttestationsRequired": {
                "description": "Optional key attestation requirements.",
                "type": "object",
                "properties": {
                  "key_storage": {
                    "description": "Required key storage attestations.",
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "user_authentication": {
                    "description": "Required user authentication attestations.",
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  }
                },
                "additionalProperties": false
              },
              "proofTypesSupported": {
                "description": "Supported proof types for issuance requests.",
                "type": "array",
                "items": {
                  "type": "string",
                  "enum": [
                    "jwt",
                    "attestation"
                  ]
                }
              },
              "credentialReusePolicy": {
                "description": "Optional PID/EAA reuse policy published in credential metadata.",
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1
                  },
                  "options": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "details": {
                          "minItems": 1,
                          "type": "array",
                          "items": {
                            "type": "string",
                            "enum": [
                              "once_only",
                              "limited_time",
                              "limited-time",
                              "rotating-batch",
                              "per-relying-party"
                            ]
                          }
                        },
                        "batch_size": {
                          "type": "integer",
                          "minimum": 2,
                          "maximum": 9007199254740991
                        },
                        "reissue_trigger_unused": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 9007199254740991
                        },
                        "reissue_trigger_lifetime_left": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 9007199254740991
                        }
                      },
                      "required": [
                        "details"
                      ],
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "id"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "format",
              "display"
            ],
            "additionalProperties": false,
            "description": "Issuer metadata-facing credential configuration."
          },
          "fields": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/CredentialConfigCreate/$defs/__schema0"
            },
            "description": "Claim field definitions for credential issuance."
          },
          "attributeProviderId": {
            "description": "Optional attribute provider id used to resolve claim values.",
            "type": [
              "string",
              "null"
            ]
          },
          "webhookEndpointId": {
            "description": "Not used for notifications: they go to the webhook endpoint of the offer.",
            "type": [
              "string",
              "null"
            ]
          },
          "vct": {
            "description": "Optional VCT value or structured VCT metadata.",
            "anyOf": [
              {
                "type": "string"
              },
              {
                "type": "object",
                "properties": {
                  "vct": {
                    "description": "VCT identifier.",
                    "type": "string"
                  },
                  "name": {
                    "description": "Human-readable VCT name.",
                    "type": "string"
                  },
                  "description": {
                    "description": "Optional VCT description.",
                    "type": "string"
                  },
                  "extends": {
                    "description": "Optional base VCT reference.",
                    "type": "string"
                  },
                  "extends#integrity": {
                    "description": "Integrity hash for the extends reference.",
                    "type": "string"
                  },
                  "schema_uri": {
                    "description": "Optional schema URI for the VCT.",
                    "type": "string"
                  },
                  "schema_uri#integrity": {
                    "description": "Integrity hash for schema_uri.",
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "keyBinding": {
            "description": "Enable key binding requirements.",
            "type": "boolean"
          },
          "keyChainId": {
            "description": "Optional key chain id used for credential signing.",
            "type": "string",
            "minLength": 1
          },
          "statusManagement": {
            "description": "Enable status management for issued credentials.",
            "type": "boolean"
          },
          "activeCredentials": {
            "description": "Optional issuer-side policy limiting simultaneously active credentials per subject. Requires statusManagement.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "enabled": {
                    "type": "boolean",
                    "description": "Ensure a subject has at most one active credential of this configuration."
                  },
                  "tracking": {
                    "description": "How the subject's active credential set is tracked. Only 'internal' (pseudonymous, issuer-side) is currently supported.",
                    "type": "string",
                    "enum": [
                      "internal"
                    ]
                  }
                },
                "required": [
                  "enabled"
                ],
                "additionalProperties": false,
                "description": "Issuer-side policy limiting the number of simultaneously active credentials per subject."
              },
              {
                "type": "null"
              }
            ]
          },
          "iaeActions": {
            "description": "Interactive authorization steps (a presentation or a web flow) that the wallet completes, in order, before the credential is issued.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "oneOf": [
                    {
                      "type": "object",
                      "properties": {
                        "type": {
                          "type": "string",
                          "const": "openid4vp_presentation",
                          "description": "Trigger an OpenID4VP presentation action."
                        },
                        "label": {
                          "description": "Optional UI label for the action.",
                          "type": "string"
                        },
                        "presentationConfigId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Presentation configuration id to execute."
                        }
                      },
                      "required": [
                        "type",
                        "presentationConfigId"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "type": {
                          "type": "string",
                          "const": "redirect_to_web",
                          "description": "Trigger a redirect-to-web action."
                        },
                        "label": {
                          "description": "Optional UI label for the action.",
                          "type": "string"
                        },
                        "url": {
                          "type": "string",
                          "format": "uri",
                          "description": "Destination URL for the redirect action."
                        },
                        "callbackUrl": {
                          "description": "Optional callback URL after redirect completion.",
                          "type": "string",
                          "format": "uri"
                        },
                        "description": {
                          "description": "Optional action description.",
                          "type": "string"
                        }
                      },
                      "required": [
                        "type",
                        "url"
                      ],
                      "additionalProperties": false
                    }
                  ],
                  "description": "In-app experience action definitions."
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "sdJwtTrustFormat": {
            "description": "Trust format used for SD-JWT verification metadata.",
            "anyOf": [
              {
                "type": "string",
                "enum": [
                  "x5c",
                  "federation"
                ]
              },
              {
                "type": "null"
              }
            ]
          },
          "lifeTime": {
            "description": "Credential lifetime in seconds.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "schemaMeta": {
            "description": "Optional schema metadata and trust bindings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "id": {
                    "description": "Optional schema metadata identifier.",
                    "type": "string"
                  },
                  "name": {
                    "description": "Optional schema metadata name.",
                    "type": "string"
                  },
                  "version": {
                    "type": "string",
                    "description": "Schema metadata version."
                  },
                  "rulebookURI": {
                    "description": "Optional rulebook URI reference.",
                    "type": "string"
                  },
                  "attestationLoS": {
                    "type": "string",
                    "enum": [
                      "iso_18045_high",
                      "iso_18045_moderate",
                      "iso_18045_enhanced-basic",
                      "iso_18045_basic"
                    ],
                    "description": "Assurance level for attestation requirements."
                  },
                  "bindingType": {
                    "type": "string",
                    "enum": [
                      "claim",
                      "key",
                      "biometric",
                      "none"
                    ],
                    "description": "Subject binding type."
                  },
                  "schemaURIs": {
                    "description": "Optional schema URI entries.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "credentialConfigId": {
                          "description": "Optional credential configuration id this schema URI applies to.",
                          "type": "string"
                        },
                        "format": {
                          "description": "Optional credential format for this schema URI.",
                          "type": "string"
                        },
                        "uri": {
                          "description": "Schema URI reference.",
                          "type": "string"
                        },
                        "meta": {
                          "description": "Optional metadata attached to the schema URI.",
                          "type": "object",
                          "propertyNames": {
                            "type": "string"
                          },
                          "additionalProperties": {}
                        }
                      },
                      "additionalProperties": false
                    }
                  },
                  "trustedAuthorities": {
                    "description": "Optional trusted authority entries.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "trustListId": {
                          "description": "Optional trust list id.",
                          "type": "string"
                        },
                        "frameworkType": {
                          "description": "Trust framework type. `x509` takes a root certificate in `value` and no `verificationMethod`.",
                          "type": "string",
                          "enum": [
                            "aki",
                            "etsi_tl",
                            "openid_federation",
                            "x509"
                          ]
                        },
                        "value": {
                          "description": "Framework-specific authority value, for example the trust list URL for `etsi_tl` or the root certificate (base64 DER or PEM) for `x509`.",
                          "type": "string"
                        },
                        "verificationMethod": {
                          "description": "Verification method descriptor.",
                          "anyOf": [
                            {
                              "type": "object",
                              "propertyNames": {
                                "type": "string"
                              },
                              "additionalProperties": {}
                            },
                            {
                              "type": "string"
                            }
                          ]
                        }
                      },
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "version",
                  "attestationLoS",
                  "bindingType"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "embeddedDisclosurePolicy": {
            "description": "Optional embedded disclosure policy.",
            "anyOf": [
              {
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "attestationBased",
                        "description": "Attestation-based policy discriminator."
                      },
                      "values": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "properties": {
                            "claims": {
                              "description": "Claims constraints considered by policy evaluation.",
                              "type": "array",
                              "items": {}
                            },
                            "credentials": {
                              "type": "array",
                              "items": {},
                              "description": "Credential constraints considered by policy evaluation."
                            },
                            "credential_sets": {
                              "description": "Optional credential set constraints.",
                              "type": "array",
                              "items": {}
                            }
                          },
                          "required": [
                            "credentials"
                          ],
                          "additionalProperties": false
                        },
                        "description": "Attestation requirements used for policy enforcement."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "none",
                        "description": "No disclosure policy enforcement."
                      }
                    },
                    "required": [
                      "policy"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "allowList",
                        "description": "Allow-list based policy discriminator."
                      },
                      "values": {
                        "type": "array",
                        "items": {
                          "type": "string"
                        },
                        "description": "Allowed values for policy checks."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "rootOfTrust",
                        "description": "Root-of-trust policy discriminator."
                      },
                      "values": {
                        "type": "string",
                        "description": "Root-of-trust identifier or reference."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "Embedded disclosure policy configuration."
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "id",
          "config",
          "fields"
        ],
        "additionalProperties": false,
        "description": "Payload for creating credential issuance configuration.",
        "$defs": {
          "__schema0": {
            "type": "object",
            "properties": {
              "path": {
                "type": "array",
                "items": {
                  "type": [
                    "string",
                    "number",
                    "null"
                  ]
                },
                "description": "Path to this claim inside the credential payload."
              },
              "type": {
                "type": "string",
                "enum": [
                  "string",
                  "number",
                  "integer",
                  "boolean",
                  "object",
                  "array"
                ],
                "description": "Data type of the claim value."
              },
              "defaultValue": {
                "description": "Optional default value for this field."
              },
              "mandatory": {
                "description": "Whether the field is required at issuance time.",
                "type": "boolean"
              },
              "disclosable": {
                "description": "Whether the claim is selectively disclosable.",
                "type": "boolean"
              },
              "namespace": {
                "description": "Optional namespace for claim grouping.",
                "type": "string"
              },
              "display": {
                "description": "Localized display metadata for this field.",
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "locale": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Locale tag for the display entry."
                    },
                    "name": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Human-readable field name."
                    },
                    "description": {
                      "description": "Optional field description for this locale.",
                      "type": "string"
                    }
                  },
                  "required": [
                    "locale",
                    "name"
                  ],
                  "additionalProperties": false
                }
              },
              "constraints": {
                "description": "Optional validation constraints for the claim value.",
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {}
              },
              "children": {
                "description": "Nested child claim definitions for object or array fields.",
                "type": "array",
                "items": {
                  "$ref": "#/$defs/CredentialConfigCreate/$defs/__schema0"
                }
              }
            },
            "required": [
              "path",
              "type"
            ],
            "additionalProperties": false
          }
        },
        "title": "CredentialConfigCreate"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v2/IssuanceConfigFile.schema.json",
    "title": "IssuanceConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v2/IssuanceConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "$ref": "#/$defs/IssuanceConfig"
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "IssuanceConfig": {
        "type": "object",
        "properties": {
          "batchSize": {
            "description": "Optional issuance batch size.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "dPopRequired": {
            "description": "Require DPoP proofs for issuance endpoints.",
            "type": "boolean"
          },
          "walletAttestationRequired": {
            "description": "Default wallet attestation requirement for managed authorization servers.",
            "type": "boolean"
          },
          "walletProviderTrustLists": {
            "description": "Shared wallet provider trust lists for key attestations and default authorization server wallet authentication.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "trustListId": {
                  "type": "string",
                  "minLength": 1
                },
                "url": {
                  "description": "URL of the wallet provider trust list.",
                  "type": "string",
                  "format": "uri"
                },
                "verifierKey": {
                  "description": "Optional verifier key material used for trust list verification.",
                  "type": "object",
                  "propertyNames": {
                    "type": "string"
                  },
                  "additionalProperties": {}
                },
                "verifierX509Der": {
                  "description": "Optional verifier certificate in DER/base64 form.",
                  "type": "string"
                }
              },
              "additionalProperties": false
            }
          },
          "signingKeyId": {
            "description": "Default signing key chain id for credential issuance.",
            "type": "string",
            "minLength": 1
          },
          "authorizationServers": {
            "minItems": 1,
            "type": "array",
            "items": {
              "oneOf": [
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "external",
                      "description": "Use an externally managed authorization server."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "issuer": {
                      "type": "string",
                      "format": "uri",
                      "description": "Issuer URL for the external authorization server."
                    },
                    "sessionBinding": {
                      "description": "Explicit mapping from an external access-token claim to an existing issuance session.",
                      "type": "object",
                      "properties": {
                        "method": {
                          "type": "string",
                          "const": "access_token_claim",
                          "description": "Read the correlation value from a configured access-token claim."
                        },
                        "claim": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Claim name that contains the issuance-session correlation value."
                        }
                      },
                      "required": [
                        "method",
                        "claim"
                      ],
                      "additionalProperties": false
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "issuer"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "oid4vp",
                      "description": "Use OID4VP-based authorization server chaining."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "presentationConfigId": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Presentation configuration id used during authorization."
                    },
                    "immediateWalletRedirect": {
                      "description": "Redirect wallets immediately after authorization response creation.",
                      "type": "boolean"
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "presentationConfigId"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "chained",
                      "description": "Use upstream OIDC as authorization source."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "upstream": {
                      "type": "object",
                      "properties": {
                        "issuer": {
                          "type": "string",
                          "format": "uri",
                          "description": "Upstream OIDC issuer URL."
                        },
                        "clientId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Client id for upstream OIDC authentication."
                        },
                        "clientSecret": {
                          "description": "Optional client secret for upstream OIDC authentication.",
                          "type": "string",
                          "minLength": 1
                        },
                        "scopes": {
                          "description": "Optional scopes requested from the upstream issuer.",
                          "type": "array",
                          "items": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "required": [
                        "issuer",
                        "clientId"
                      ],
                      "additionalProperties": false,
                      "description": "Upstream OIDC connection settings."
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "upstream"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "built-in",
                      "description": "Use EUDIPLO built-in authorization server."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id"
                  ],
                  "additionalProperties": false
                }
              ],
              "description": "Supported authorization server configurations."
            },
            "description": "Configured authorization server entries."
          },
          "federation": {
            "description": "Optional OpenID Federation settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "role": {
                    "description": "Federation role for this issuer.",
                    "type": "string",
                    "enum": [
                      "trust_anchor",
                      "intermediate",
                      "leaf"
                    ]
                  },
                  "mode": {
                    "description": "Federation operation mode.",
                    "type": "string",
                    "enum": [
                      "federation-only",
                      "hybrid"
                    ]
                  },
                  "entityId": {
                    "description": "Optional local federation entity id.",
                    "type": "string"
                  },
                  "enforceSigningPolicy": {
                    "description": "Enforce strict signing policy checks.",
                    "type": "boolean"
                  },
                  "cacheTtlSeconds": {
                    "description": "Cache time-to-live for federation metadata in seconds.",
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 9007199254740991
                  },
                  "trustAnchors": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "entityId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Federation trust anchor entity id."
                        },
                        "entityConfigurationUri": {
                          "type": "string",
                          "format": "uri",
                          "description": "Entity configuration URI for the trust anchor."
                        }
                      },
                      "required": [
                        "entityId",
                        "entityConfigurationUri"
                      ],
                      "additionalProperties": false
                    },
                    "description": "Federation trust anchors."
                  }
                },
                "required": [
                  "trustAnchors"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "registrationCertificate": {
            "description": "Optional registration certificate settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "enabled": {
                    "description": "Enable issuer registration certificate support.",
                    "type": "boolean"
                  },
                  "mode": {
                    "description": "How registration certificate data is provided.",
                    "type": "string",
                    "enum": [
                      "import",
                      "generate"
                    ]
                  },
                  "jwt": {
                    "description": "Optional registration certificate JWT when using import mode.",
                    "type": "string"
                  },
                  "privacyPolicy": {
                    "description": "Optional privacy policy URI.",
                    "type": "string"
                  },
                  "supportUri": {
                    "description": "Optional support URI.",
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "display": {
            "description": "Localized issuer metadata shown to wallets.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "name": {
                  "description": "Issuer display name.",
                  "type": "string"
                },
                "locale": {
                  "description": "Locale tag for this display entry.",
                  "type": "string"
                },
                "logo": {
                  "description": "Optional issuer logo metadata.",
                  "type": "object",
                  "properties": {
                    "uri": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Logo URI."
                    },
                    "alt_text": {
                      "description": "Optional localized alternative text.",
                      "type": "string"
                    }
                  },
                  "required": [
                    "uri"
                  ],
                  "additionalProperties": {}
                }
              },
              "additionalProperties": {}
            }
          },
          "notificationEndpointEnabled": {
            "description": "Whether the OID4VCI notification endpoint is exposed for this issuance configuration.",
            "type": "boolean"
          },
          "credentialResponseEncryption": {
            "description": "Enable encrypted credential responses.",
            "type": "boolean"
          },
          "credentialRequestEncryption": {
            "description": "Require encrypted credential requests.",
            "type": "boolean"
          },
          "txCodeMaxAttempts": {
            "description": "Maximum verification attempts for transaction codes. Null resets to defaults.",
            "anyOf": [
              {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          },
          "offerLifetimeSeconds": {
            "description": "Default lifetime of credential offers in seconds. Can be overridden per offer request. Null or unset: offers do not expire.",
            "anyOf": [
              {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "authorizationServers"
        ],
        "additionalProperties": false,
        "title": "IssuanceConfig"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v2/KeyChainConfigFile.schema.json",
    "title": "KeyChainConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v2/KeyChainConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ]
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "description": {
            "type": "string"
          },
          "usageType": {
            "type": "string",
            "enum": [
              "access",
              "attestation",
              "trustList",
              "statusList",
              "encrypt"
            ]
          },
          "type": {
            "description": "Key chain type. For a `private-jwk` key source without `activeJwk`, `standalone` makes `jwk` the signing key and `crt` its chain, leaf first; `internalChain` makes `jwk` a CA key and the last `crt` entry its CA certificate (created if `crt` is omitted), and the import generates a new signing key with a certificate issued by it. Without `type`, `jwk` is a CA key only if `rotationPolicy.enabled` is true and `crt` is not a single self-signed certificate that is not a CA. For `regenerate`, it is the type of the new key chain and must equal `keySource.keyChainType` if both are set. For the other key sources, it must match the key chain they describe.",
            "type": "string",
            "enum": [
              "standalone",
              "internalChain"
            ]
          },
          "keySource": {
            "oneOf": [
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "private-jwk"
                  },
                  "jwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string",
                        "description": "Key type (for example EC)."
                      },
                      "x": {
                        "type": "string",
                        "description": "Elliptic curve public x coordinate."
                      },
                      "y": {
                        "type": "string",
                        "description": "Elliptic curve public y coordinate."
                      },
                      "crv": {
                        "type": "string",
                        "description": "Elliptic curve name."
                      },
                      "d": {
                        "type": "string",
                        "description": "Private key value."
                      },
                      "alg": {
                        "description": "Optional algorithm hint.",
                        "type": "string"
                      },
                      "kid": {
                        "description": "Optional key identifier.",
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv",
                      "d"
                    ],
                    "additionalProperties": false
                  },
                  "activeJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string",
                        "description": "Key type (for example EC)."
                      },
                      "x": {
                        "type": "string",
                        "description": "Elliptic curve public x coordinate."
                      },
                      "y": {
                        "type": "string",
                        "description": "Elliptic curve public y coordinate."
                      },
                      "crv": {
                        "type": "string",
                        "description": "Elliptic curve name."
                      },
                      "d": {
                        "type": "string",
                        "description": "Private key value."
                      },
                      "alg": {
                        "description": "Optional algorithm hint.",
                        "type": "string"
                      },
                      "kid": {
                        "description": "Optional key identifier.",
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv",
                      "d"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "type",
                  "jwk"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "external-reference"
                  },
                  "provider": {
                    "type": "string"
                  },
                  "externalKeyId": {
                    "type": "string"
                  },
                  "publicJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string"
                      },
                      "x": {
                        "type": "string"
                      },
                      "y": {
                        "type": "string"
                      },
                      "crv": {
                        "type": "string"
                      },
                      "alg": {
                        "type": "string"
                      },
                      "kid": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv"
                    ],
                    "additionalProperties": false
                  },
                  "activeExternalKeyId": {
                    "type": "string"
                  },
                  "activePublicJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string"
                      },
                      "x": {
                        "type": "string"
                      },
                      "y": {
                        "type": "string"
                      },
                      "crv": {
                        "type": "string"
                      },
                      "alg": {
                        "type": "string"
                      },
                      "kid": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "type",
                  "provider",
                  "externalKeyId",
                  "publicJwk"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "required"
                  },
                  "publicJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string"
                      },
                      "x": {
                        "type": "string"
                      },
                      "y": {
                        "type": "string"
                      },
                      "crv": {
                        "type": "string"
                      },
                      "alg": {
                        "type": "string"
                      },
                      "kid": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "type"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "regenerate"
                  },
                  "keyChainType": {
                    "type": "string",
                    "enum": [
                      "standalone",
                      "internalChain"
                    ]
                  }
                },
                "required": [
                  "type"
                ],
                "additionalProperties": false
              }
            ]
          },
          "crt": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "activeCertificate": {
            "description": "Active certificate for an internal key chain.",
            "type": "string"
          },
          "kmsProvider": {
            "type": "string"
          },
          "rotationPolicy": {
            "type": "object",
            "properties": {
              "enabled": {
                "type": "boolean"
              },
              "intervalDays": {
                "anyOf": [
                  {
                    "type": "number",
                    "minimum": 1,
                    "maximum": 3650
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "certValidityDays": {
                "anyOf": [
                  {
                    "type": "number",
                    "minimum": 1,
                    "maximum": 3650
                  },
                  {
                    "type": "null"
                  }
                ]
              }
            },
            "required": [
              "enabled"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "usageType",
          "keySource"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "$schema",
      "metadata",
      "spec"
    ],
    "additionalProperties": false
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v2/KeyChainDefaultsConfigFile.schema.json",
    "title": "KeyChainDefaultsConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v2/KeyChainDefaultsConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ]
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "type": "object",
        "properties": {
          "access": {
            "description": "ID of the access key chain used where no configuration names one: presentation requests of configurations without accessKeyChainId and the signed issuer metadata. Without it, EUDIPLO picks one of the tenant's access key chains by rule.",
            "type": "string",
            "minLength": 1
          },
          "authorizationServer": {
            "description": "ID of the authorization server key chain (usage type authorizationServer) that signs the access tokens of authorization servers without token.signingKeyId and is published in their JWKS. Without it, EUDIPLO uses the tenant's oldest authorization server key chain and creates one with ID authorization-server when the tenant has none.",
            "type": "string",
            "minLength": 1
          }
        },
        "additionalProperties": false,
        "description": "The tenant's key chain per usage type, used where no configuration names one. A usage type without an entry uses a key chain picked by rule."
      }
    },
    "required": [
      "$schema",
      "metadata",
      "spec"
    ],
    "additionalProperties": false
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v2/KmsConfigFile.schema.json",
    "title": "KmsConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v2/KmsConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "$ref": "#/$defs/KmsConfigDto"
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "KmsConfigDto": {
        "type": "object",
        "properties": {
          "defaultProvider": {
            "description": "ID of the default KMS provider. Defaults to \"db\" if not set.",
            "examples": [
              "main-vault"
            ],
            "anyOf": [
              {
                "type": "string",
                "minLength": 1
              },
              {
                "type": "string",
                "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
              }
            ]
          },
          "providers": {
            "type": "array",
            "items": {
              "oneOf": [
                {
                  "type": "object",
                  "properties": {
                    "id": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Unique identifier for this provider instance. Used when generating keys to specify which provider to use.",
                      "examples": [
                        "main-vault"
                      ]
                    },
                    "type": {
                      "type": "string",
                      "const": "db",
                      "description": "Type of the KMS provider.",
                      "examples": [
                        "db"
                      ]
                    },
                    "description": {
                      "description": "Human-readable description of this provider instance.",
                      "examples": [
                        "Production HashiCorp Vault for signing keys"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "algorithms": {
                      "description": "Signing algorithms new key chains of this provider may use: ES256 (P-256), ES384 (P-384), ES512 (P-521). Defaults to all three for db, vault and aws-kms. For pkcs11, http and csc, whose backends may not support every curve, it defaults to defaultAlgorithm (ES256 unless set). Existing keys keep signing with their own algorithm.",
                      "examples": [
                        [
                          "ES256",
                          "ES384"
                        ]
                      ],
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "type": "string",
                        "enum": [
                          "ES256",
                          "ES384",
                          "ES512"
                        ]
                      }
                    },
                    "defaultAlgorithm": {
                      "description": "Algorithm used when a key chain is created without one. Must be in algorithms. Defaults to ES256 if allowed, otherwise the first entry of algorithms.",
                      "examples": [
                        "ES256"
                      ],
                      "type": "string",
                      "enum": [
                        "ES256",
                        "ES384",
                        "ES512"
                      ]
                    }
                  },
                  "required": [
                    "id",
                    "type"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "id": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Unique identifier for this provider instance. Used when generating keys to specify which provider to use.",
                      "examples": [
                        "main-vault"
                      ]
                    },
                    "type": {
                      "type": "string",
                      "const": "vault",
                      "description": "Type of the KMS provider.",
                      "examples": [
                        "vault"
                      ]
                    },
                    "description": {
                      "description": "Human-readable description of this provider instance.",
                      "examples": [
                        "Production HashiCorp Vault for signing keys"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "algorithms": {
                      "description": "Signing algorithms new key chains of this provider may use: ES256 (P-256), ES384 (P-384), ES512 (P-521). Defaults to all three for db, vault and aws-kms. For pkcs11, http and csc, whose backends may not support every curve, it defaults to defaultAlgorithm (ES256 unless set). Existing keys keep signing with their own algorithm.",
                      "examples": [
                        [
                          "ES256",
                          "ES384"
                        ]
                      ],
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "type": "string",
                        "enum": [
                          "ES256",
                          "ES384",
                          "ES512"
                        ]
                      }
                    },
                    "defaultAlgorithm": {
                      "description": "Algorithm used when a key chain is created without one. Must be in algorithms. Defaults to ES256 if allowed, otherwise the first entry of algorithms.",
                      "examples": [
                        "ES256"
                      ],
                      "type": "string",
                      "enum": [
                        "ES256",
                        "ES384",
                        "ES512"
                      ]
                    },
                    "vaultUrl": {
                      "anyOf": [
                        {
                          "type": "string",
                          "format": "uri"
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "URL of the HashiCorp Vault instance. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${VAULT_URL}"
                      ]
                    },
                    "vaultToken": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Authentication token for HashiCorp Vault. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${VAULT_TOKEN}"
                      ]
                    }
                  },
                  "required": [
                    "id",
                    "type",
                    "vaultUrl",
                    "vaultToken"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "id": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Unique identifier for this provider instance. Used when generating keys to specify which provider to use.",
                      "examples": [
                        "main-vault"
                      ]
                    },
                    "type": {
                      "type": "string",
                      "const": "aws-kms",
                      "description": "Type of the KMS provider.",
                      "examples": [
                        "aws-kms"
                      ]
                    },
                    "description": {
                      "description": "Human-readable description of this provider instance.",
                      "examples": [
                        "Production HashiCorp Vault for signing keys"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "algorithms": {
                      "description": "Signing algorithms new key chains of this provider may use: ES256 (P-256), ES384 (P-384), ES512 (P-521). Defaults to all three for db, vault and aws-kms. For pkcs11, http and csc, whose backends may not support every curve, it defaults to defaultAlgorithm (ES256 unless set). Existing keys keep signing with their own algorithm.",
                      "examples": [
                        [
                          "ES256",
                          "ES384"
                        ]
                      ],
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "type": "string",
                        "enum": [
                          "ES256",
                          "ES384",
                          "ES512"
                        ]
                      }
                    },
                    "defaultAlgorithm": {
                      "description": "Algorithm used when a key chain is created without one. Must be in algorithms. Defaults to ES256 if allowed, otherwise the first entry of algorithms.",
                      "examples": [
                        "ES256"
                      ],
                      "type": "string",
                      "enum": [
                        "ES256",
                        "ES384",
                        "ES512"
                      ]
                    },
                    "region": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "AWS region for KMS. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${AWS_REGION}"
                      ]
                    },
                    "accessKeyId": {
                      "description": "AWS access key ID. Optional — uses SDK credential chain if not provided. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${AWS_ACCESS_KEY_ID}"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "secretAccessKey": {
                      "description": "AWS secret access key. Optional — uses SDK credential chain if not provided. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${AWS_SECRET_ACCESS_KEY}"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    }
                  },
                  "required": [
                    "id",
                    "type",
                    "region"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "id": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Unique identifier for this provider instance. Used when generating keys to specify which provider to use.",
                      "examples": [
                        "main-vault"
                      ]
                    },
                    "type": {
                      "type": "string",
                      "const": "pkcs11",
                      "description": "Type of the KMS provider.",
                      "examples": [
                        "pkcs11"
                      ]
                    },
                    "description": {
                      "description": "Human-readable description of this provider instance.",
                      "examples": [
                        "Production HashiCorp Vault for signing keys"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "algorithms": {
                      "description": "Signing algorithms new key chains of this provider may use: ES256 (P-256), ES384 (P-384), ES512 (P-521). Defaults to all three for db, vault and aws-kms. For pkcs11, http and csc, whose backends may not support every curve, it defaults to defaultAlgorithm (ES256 unless set). Existing keys keep signing with their own algorithm.",
                      "examples": [
                        [
                          "ES256",
                          "ES384"
                        ]
                      ],
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "type": "string",
                        "enum": [
                          "ES256",
                          "ES384",
                          "ES512"
                        ]
                      }
                    },
                    "defaultAlgorithm": {
                      "description": "Algorithm used when a key chain is created without one. Must be in algorithms. Defaults to ES256 if allowed, otherwise the first entry of algorithms.",
                      "examples": [
                        "ES256"
                      ],
                      "type": "string",
                      "enum": [
                        "ES256",
                        "ES384",
                        "ES512"
                      ]
                    },
                    "library": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Absolute path to the PKCS#11 module library (.so/.dll/.dylib). Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${PKCS11_LIBRARY}"
                      ]
                    },
                    "slot": {
                      "description": "Slot selection. Either the numeric slot index (as a string for ENV interpolation, or a number) or the token label. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${PKCS11_SLOT}"
                      ],
                      "type": [
                        "number",
                        "string"
                      ]
                    },
                    "pin": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "User PIN used for C_Login. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${PKCS11_PIN}"
                      ]
                    },
                    "readOnly": {
                      "description": "Open the PKCS#11 session in read-only mode. Defaults to false.",
                      "examples": [
                        false
                      ],
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "id",
                    "type",
                    "library",
                    "slot",
                    "pin"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "id": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Unique identifier for this provider instance. Used when generating keys to specify which provider to use.",
                      "examples": [
                        "main-vault"
                      ]
                    },
                    "type": {
                      "type": "string",
                      "const": "http",
                      "description": "Type of the KMS provider.",
                      "examples": [
                        "http"
                      ]
                    },
                    "description": {
                      "description": "Human-readable description of this provider instance.",
                      "examples": [
                        "Production HashiCorp Vault for signing keys"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "algorithms": {
                      "description": "Signing algorithms new key chains of this provider may use: ES256 (P-256), ES384 (P-384), ES512 (P-521). Defaults to all three for db, vault and aws-kms. For pkcs11, http and csc, whose backends may not support every curve, it defaults to defaultAlgorithm (ES256 unless set). Existing keys keep signing with their own algorithm.",
                      "examples": [
                        [
                          "ES256",
                          "ES384"
                        ]
                      ],
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "type": "string",
                        "enum": [
                          "ES256",
                          "ES384",
                          "ES512"
                        ]
                      }
                    },
                    "defaultAlgorithm": {
                      "description": "Algorithm used when a key chain is created without one. Must be in algorithms. Defaults to ES256 if allowed, otherwise the first entry of algorithms.",
                      "examples": [
                        "ES256"
                      ],
                      "type": "string",
                      "enum": [
                        "ES256",
                        "ES384",
                        "ES512"
                      ]
                    },
                    "baseUrl": {
                      "anyOf": [
                        {
                          "type": "string",
                          "format": "uri"
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Base URL of the remote KMS microservice (no trailing slash). Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${KMS_SERVICE_URL}"
                      ]
                    },
                    "auth": {
                      "description": "Authentication method for the remote KMS service. Supports bearer token, OAuth 2.0 client credentials, and mutual TLS. Omit (or set type to \"none\") for unauthenticated services.",
                      "oneOf": [
                        {
                          "type": "object",
                          "properties": {
                            "type": {
                              "type": "string",
                              "const": "none",
                              "description": "No authentication — suitable for services on a trusted private network.",
                              "examples": [
                                "none"
                              ]
                            }
                          },
                          "required": [
                            "type"
                          ],
                          "additionalProperties": false
                        },
                        {
                          "type": "object",
                          "properties": {
                            "type": {
                              "type": "string",
                              "const": "bearer",
                              "description": "Static Bearer token sent as Authorization: Bearer <token>.",
                              "examples": [
                                "bearer"
                              ]
                            },
                            "token": {
                              "anyOf": [
                                {
                                  "type": "string",
                                  "minLength": 1
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ],
                              "description": "Bearer token value. Supports ${ENV_VAR} placeholders.",
                              "examples": [
                                "${KMS_API_KEY}"
                              ]
                            }
                          },
                          "required": [
                            "type",
                            "token"
                          ],
                          "additionalProperties": false
                        },
                        {
                          "type": "object",
                          "properties": {
                            "type": {
                              "type": "string",
                              "const": "oauth2-client-credentials",
                              "description": "OAuth 2.0 Client Credentials — EUDIPLO fetches and caches short-lived tokens.",
                              "examples": [
                                "oauth2-client-credentials"
                              ]
                            },
                            "tokenUrl": {
                              "anyOf": [
                                {
                                  "type": "string",
                                  "format": "uri"
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ],
                              "description": "Token endpoint URL (e.g. Keycloak, Entra ID). Supports ${ENV_VAR} placeholders.",
                              "examples": [
                                "${IAM_TOKEN_URL}"
                              ]
                            },
                            "clientId": {
                              "anyOf": [
                                {
                                  "type": "string",
                                  "minLength": 1
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ],
                              "description": "OAuth 2.0 client ID. Supports ${ENV_VAR} placeholders.",
                              "examples": [
                                "${KMS_CLIENT_ID}"
                              ]
                            },
                            "clientSecret": {
                              "anyOf": [
                                {
                                  "type": "string",
                                  "minLength": 1
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ],
                              "description": "OAuth 2.0 client secret. Supports ${ENV_VAR} placeholders.",
                              "examples": [
                                "${KMS_CLIENT_SECRET}"
                              ]
                            },
                            "scope": {
                              "description": "Space-separated list of OAuth 2.0 scopes to request. Optional.",
                              "examples": [
                                "kms:sign kms:admin"
                              ],
                              "anyOf": [
                                {
                                  "type": "string",
                                  "minLength": 1
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ]
                            }
                          },
                          "required": [
                            "type",
                            "tokenUrl",
                            "clientId",
                            "clientSecret"
                          ],
                          "additionalProperties": false
                        },
                        {
                          "type": "object",
                          "properties": {
                            "type": {
                              "type": "string",
                              "const": "mtls",
                              "description": "Mutual TLS — EUDIPLO presents a client certificate on every connection.",
                              "examples": [
                                "mtls"
                              ]
                            },
                            "certFile": {
                              "anyOf": [
                                {
                                  "type": "string",
                                  "minLength": 1
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ],
                              "description": "Absolute path to the PEM-encoded client certificate file. Supports ${ENV_VAR} placeholders.",
                              "examples": [
                                "/etc/certs/eudiplo.crt"
                              ]
                            },
                            "keyFile": {
                              "anyOf": [
                                {
                                  "type": "string",
                                  "minLength": 1
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ],
                              "description": "Absolute path to the PEM-encoded private key file for the client certificate. Supports ${ENV_VAR} placeholders.",
                              "examples": [
                                "/etc/certs/eudiplo.key"
                              ]
                            },
                            "caFile": {
                              "description": "Absolute path to the PEM-encoded CA bundle to trust for the remote server's certificate. Omit to use the system CA store.",
                              "examples": [
                                "/etc/certs/ca.crt"
                              ],
                              "anyOf": [
                                {
                                  "type": "string",
                                  "minLength": 1
                                },
                                {
                                  "type": "string",
                                  "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                                }
                              ]
                            }
                          },
                          "required": [
                            "type",
                            "certFile",
                            "keyFile"
                          ],
                          "additionalProperties": false
                        }
                      ]
                    },
                    "keysPath": {
                      "description": "Path prefix for key endpoints on the remote service. Defaults to /keys.",
                      "examples": [
                        "/v1/keys"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "healthPath": {
                      "description": "Path for the health check endpoint on the remote service. Defaults to /health.",
                      "examples": [
                        "/health"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "canImport": {
                      "description": "Whether the remote service supports key import via POST {keysPath}/{kid}/import. Defaults to false.",
                      "examples": [
                        false
                      ],
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "id",
                    "type",
                    "baseUrl"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "id": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Unique identifier for this provider instance. Used when generating keys to specify which provider to use.",
                      "examples": [
                        "main-vault"
                      ]
                    },
                    "type": {
                      "type": "string",
                      "const": "csc",
                      "description": "Type of the KMS provider.",
                      "examples": [
                        "csc"
                      ]
                    },
                    "description": {
                      "description": "Human-readable description of this provider instance.",
                      "examples": [
                        "Production HashiCorp Vault for signing keys"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "algorithms": {
                      "description": "Signing algorithms new key chains of this provider may use: ES256 (P-256), ES384 (P-384), ES512 (P-521). Defaults to all three for db, vault and aws-kms. For pkcs11, http and csc, whose backends may not support every curve, it defaults to defaultAlgorithm (ES256 unless set). Existing keys keep signing with their own algorithm.",
                      "examples": [
                        [
                          "ES256",
                          "ES384"
                        ]
                      ],
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "type": "string",
                        "enum": [
                          "ES256",
                          "ES384",
                          "ES512"
                        ]
                      }
                    },
                    "defaultAlgorithm": {
                      "description": "Algorithm used when a key chain is created without one. Must be in algorithms. Defaults to ES256 if allowed, otherwise the first entry of algorithms.",
                      "examples": [
                        "ES256"
                      ],
                      "type": "string",
                      "enum": [
                        "ES256",
                        "ES384",
                        "ES512"
                      ]
                    },
                    "baseUrl": {
                      "anyOf": [
                        {
                          "type": "string",
                          "format": "uri"
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "Base URL of the CSC service (without trailing slash). Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${CSC_URL}"
                      ]
                    },
                    "tokenUrl": {
                      "anyOf": [
                        {
                          "type": "string",
                          "format": "uri"
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "OAuth2 token endpoint URL for client-credentials flow. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${CSC_TOKEN_URL}"
                      ]
                    },
                    "clientId": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "OAuth2 client ID. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${CSC_CLIENT_ID}"
                      ]
                    },
                    "clientSecret": {
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ],
                      "description": "OAuth2 client secret. Supports ${ENV_VAR} placeholders.",
                      "examples": [
                        "${CSC_CLIENT_SECRET}"
                      ]
                    },
                    "scope": {
                      "description": "OAuth2 scope to request during token acquisition.",
                      "examples": [
                        "service"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "credentialId": {
                      "description": "Default CSC credential ID. If omitted, the adapter calls credentials/list and picks the first entry.",
                      "examples": [
                        "[INTESIQCSEALEC]_SEAL_351_SIGN_1781018892758"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "userId": {
                      "description": "Optional CSC user ID used in credentials/list requests.",
                      "examples": [
                        "eudiplo_user"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "apiPath": {
                      "description": "CSC API path prefix appended to baseUrl. Defaults to /csc/v2.",
                      "examples": [
                        "/csc/v2"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "hashAlgorithmOid": {
                      "description": "Hash algorithm OID for signatures/signHash and credentials/authorize. Defaults to SHA-256 OID.",
                      "examples": [
                        "2.16.840.1.101.3.4.2.1"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "signAlgorithmOid": {
                      "description": "Signature algorithm OID for signatures/signHash. Defaults to ecdsa-with-SHA256 OID.",
                      "examples": [
                        "1.2.840.10045.4.3.2"
                      ],
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "sad": {
                      "description": "Static SAD token. If set, the adapter sends it directly in signatures/signHash requests.",
                      "anyOf": [
                        {
                          "type": "string",
                          "minLength": 1
                        },
                        {
                          "type": "string",
                          "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                        }
                      ]
                    },
                    "useAuthorizeEndpoint": {
                      "description": "When true and no static SAD is provided, the adapter calls credentials/authorize to obtain SAD before signatures/signHash.",
                      "examples": [
                        false
                      ],
                      "type": "boolean"
                    },
                    "authorizeAuthData": {
                      "description": "Optional authData array passed to credentials/authorize (e.g., PIN/OTP factors).",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "id": {
                            "anyOf": [
                              {
                                "type": "string",
                                "minLength": 1
                              },
                              {
                                "type": "string",
                                "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                              }
                            ],
                            "description": "Authentication factor identifier expected by the CSC provider (e.g., PIN, OTP).",
                            "examples": [
                              "PIN"
                            ]
                          },
                          "value": {
                            "anyOf": [
                              {
                                "type": "string",
                                "minLength": 1
                              },
                              {
                                "type": "string",
                                "pattern": "^\\$\\{([A-Z0-9_]+)\\}$"
                              }
                            ],
                            "description": "Authentication factor value sent to CSC credentials/authorize.",
                            "examples": [
                              "123456"
                            ]
                          }
                        },
                        "required": [
                          "id",
                          "value"
                        ],
                        "additionalProperties": false
                      }
                    }
                  },
                  "required": [
                    "id",
                    "type",
                    "baseUrl",
                    "tokenUrl",
                    "clientId",
                    "clientSecret"
                  ],
                  "additionalProperties": false
                }
              ]
            },
            "description": "List of KMS provider configurations. Each provider must have a unique id and a type.",
            "examples": [
              [
                {
                  "id": "db",
                  "type": "db",
                  "description": "Default database provider"
                },
                {
                  "id": "main-vault",
                  "type": "vault",
                  "description": "Production Vault",
                  "vaultUrl": "${VAULT_URL}",
                  "vaultToken": "${VAULT_TOKEN}"
                },
                {
                  "id": "aws",
                  "type": "aws-kms",
                  "description": "AWS KMS",
                  "region": "${AWS_REGION}"
                }
              ]
            ]
          }
        },
        "required": [
          "providers"
        ],
        "additionalProperties": false,
        "title": "KmsConfigDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v2/PresentationConfigFile.schema.json",
    "title": "PresentationConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v2/PresentationConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/PresentationConfigCreateDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "PresentationConfigCreateDto": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Presentation configuration identifier."
          },
          "description": {
            "description": "Optional presentation configuration description.",
            "type": [
              "string",
              "null"
            ]
          },
          "lifeTime": {
            "description": "Presentation request lifetime in seconds.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "skewSeconds": {
            "description": "Clock skew tolerance in seconds.",
            "type": "integer",
            "minimum": 0,
            "maximum": 9007199254740991
          },
          "statusCheckMode": {
            "description": "Revocation/status check mode.",
            "type": "string",
            "enum": [
              "strict",
              "best_effort",
              "disabled"
            ]
          },
          "dcql_query": {
            "type": "object",
            "properties": {
              "credentials": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "oneOf": [
                    {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "minLength": 1,
                          "pattern": "^[A-Za-z0-9_-]+$",
                          "description": "Credential query identifier."
                        },
                        "multiple": {
                          "description": "Allow multiple matching credentials.",
                          "type": "boolean"
                        },
                        "claim_sets": {
                          "description": "Optional claim set constraints.",
                          "type": "array",
                          "items": {
                            "type": "array",
                            "items": {
                              "type": "string"
                            }
                          }
                        },
                        "trusted_authorities": {
                          "description": "Optional trusted authority constraints.",
                          "type": "array",
                          "items": {
                            "oneOf": [
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "etsi_tl",
                                    "description": "Trusted authority type discriminator for ETSI trust lists."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "object",
                                      "properties": {
                                        "trustListId": {
                                          "description": "Optional trust list id reference.",
                                          "type": "string"
                                        },
                                        "url": {
                                          "description": "Optional trust list URL reference.",
                                          "anyOf": [
                                            {
                                              "type": "string",
                                              "format": "uri"
                                            },
                                            {
                                              "type": "string",
                                              "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                            }
                                          ]
                                        },
                                        "verifierKey": {
                                          "description": "Optional verifier key material.",
                                          "type": "object",
                                          "propertyNames": {
                                            "type": "string"
                                          },
                                          "additionalProperties": {}
                                        },
                                        "verifierX509Der": {
                                          "description": "Optional verifier certificate in DER/base64 form.",
                                          "type": "string"
                                        }
                                      },
                                      "additionalProperties": false
                                    },
                                    "description": "Trust list references for ETSI TL verification."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "openid_federation",
                                    "description": "Trusted authority type discriminator for OpenID Federation."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "string"
                                    },
                                    "description": "OpenID Federation authority identifiers."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              }
                            ]
                          }
                        },
                        "format": {
                          "type": "string",
                          "const": "dc+sd-jwt",
                          "description": "Credential format discriminator."
                        },
                        "meta": {
                          "type": "object",
                          "properties": {
                            "vct_values": {
                              "minItems": 1,
                              "type": "array",
                              "items": {
                                "type": "string"
                              },
                              "description": "Accepted VCT values."
                            }
                          },
                          "required": [
                            "vct_values"
                          ],
                          "additionalProperties": false
                        },
                        "claims": {
                          "description": "Optional claim-level constraints.",
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "id": {
                                "description": "Optional claim query id.",
                                "type": "string"
                              },
                              "path": {
                                "type": "array",
                                "items": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "description": "Path to the claim value in presented credentials."
                              },
                              "values": {
                                "description": "Optional allowed values for the claim.",
                                "type": "array",
                                "items": {
                                  "type": "string"
                                }
                              }
                            },
                            "required": [
                              "path"
                            ],
                            "additionalProperties": false
                          }
                        }
                      },
                      "required": [
                        "id",
                        "format",
                        "meta"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "minLength": 1,
                          "pattern": "^[A-Za-z0-9_-]+$",
                          "description": "Credential query identifier."
                        },
                        "multiple": {
                          "description": "Allow multiple matching credentials.",
                          "type": "boolean"
                        },
                        "claim_sets": {
                          "description": "Optional claim set constraints.",
                          "type": "array",
                          "items": {
                            "type": "array",
                            "items": {
                              "type": "string"
                            }
                          }
                        },
                        "trusted_authorities": {
                          "description": "Optional trusted authority constraints.",
                          "type": "array",
                          "items": {
                            "oneOf": [
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "etsi_tl",
                                    "description": "Trusted authority type discriminator for ETSI trust lists."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "object",
                                      "properties": {
                                        "trustListId": {
                                          "description": "Optional trust list id reference.",
                                          "type": "string"
                                        },
                                        "url": {
                                          "description": "Optional trust list URL reference.",
                                          "anyOf": [
                                            {
                                              "type": "string",
                                              "format": "uri"
                                            },
                                            {
                                              "type": "string",
                                              "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                            }
                                          ]
                                        },
                                        "verifierKey": {
                                          "description": "Optional verifier key material.",
                                          "type": "object",
                                          "propertyNames": {
                                            "type": "string"
                                          },
                                          "additionalProperties": {}
                                        },
                                        "verifierX509Der": {
                                          "description": "Optional verifier certificate in DER/base64 form.",
                                          "type": "string"
                                        }
                                      },
                                      "additionalProperties": false
                                    },
                                    "description": "Trust list references for ETSI TL verification."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "openid_federation",
                                    "description": "Trusted authority type discriminator for OpenID Federation."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "string"
                                    },
                                    "description": "OpenID Federation authority identifiers."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              }
                            ]
                          }
                        },
                        "format": {
                          "type": "string",
                          "const": "mso_mdoc",
                          "description": "Credential format discriminator."
                        },
                        "meta": {
                          "type": "object",
                          "properties": {
                            "doctype_value": {
                              "type": "string",
                              "minLength": 1,
                              "description": "Expected mDoc doctype value."
                            }
                          },
                          "required": [
                            "doctype_value"
                          ],
                          "additionalProperties": false
                        },
                        "claims": {
                          "description": "Optional mDoc claim-level constraints.",
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "id": {
                                "description": "Optional claim query id.",
                                "type": "string"
                              },
                              "path": {
                                "type": "array",
                                "items": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "description": "Path to the claim value in presented credentials."
                              },
                              "values": {
                                "description": "Optional allowed values for the claim.",
                                "type": "array",
                                "items": {
                                  "type": "string"
                                }
                              },
                              "intent_to_retain": {
                                "description": "Whether relying party intends to retain the claim.",
                                "type": "boolean"
                              }
                            },
                            "required": [
                              "path"
                            ],
                            "additionalProperties": false
                          }
                        }
                      },
                      "required": [
                        "id",
                        "format",
                        "meta"
                      ],
                      "additionalProperties": false
                    }
                  ]
                },
                "description": "Credential queries requested by the verifier."
              },
              "credential_sets": {
                "description": "Optional higher-level credential set requirements.",
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "options": {
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "minItems": 1,
                        "type": "array",
                        "items": {
                          "type": "string"
                        }
                      },
                      "description": "Alternative credential query id combinations."
                    },
                    "required": {
                      "description": "Whether this credential set is mandatory.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "options"
                  ],
                  "additionalProperties": false
                }
              }
            },
            "required": [
              "credentials"
            ],
            "additionalProperties": false,
            "description": "DCQL query defining requested credentials and claims."
          },
          "transaction_data": {
            "description": "Optional transaction data descriptors.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "description": "Transaction data type identifier."
                    },
                    "credential_ids": {
                      "type": "array",
                      "items": {
                        "type": "string"
                      },
                      "description": "Credential query ids this transaction data applies to."
                    },
                    "payload": {
                      "description": "Transaction details. Required for TS12 SCA transaction data."
                    }
                  },
                  "required": [
                    "type",
                    "credential_ids"
                  ],
                  "additionalProperties": {}
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "registration_cert": {
            "description": "Optional registration certificate request settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string"
                  },
                  "body": {
                    "type": "object",
                    "properties": {
                      "privacy_policy": {
                        "type": "string"
                      },
                      "support_uri": {
                        "type": "string"
                      },
                      "intermediary": {
                        "type": "string"
                      },
                      "purpose": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "properties": {
                            "lang": {
                              "type": "string"
                            },
                            "content": {
                              "type": "string"
                            }
                          },
                          "required": [
                            "lang",
                            "content"
                          ],
                          "additionalProperties": false
                        }
                      },
                      "credentials": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "propertyNames": {
                            "type": "string"
                          },
                          "additionalProperties": {}
                        }
                      },
                      "provides_attestations": {
                        "type": "array",
                        "items": {
                          "type": "string",
                          "minLength": 1
                        }
                      }
                    },
                    "additionalProperties": false
                  },
                  "jwt": {
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "registrationCertImportJwt": {
            "description": "Optional imported registration certificate JWT.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertImportId": {
            "description": "Optional registrar-side registration certificate id.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodyPrivacyPolicy": {
            "description": "Optional registration certificate privacy policy URI.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodySupportUri": {
            "description": "Optional registration certificate support URI.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodyIntermediary": {
            "description": "Optional registration certificate intermediary.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodyPurpose": {
            "description": "Optional registration certificate purpose entries.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "lang": {
                      "type": "string"
                    },
                    "content": {
                      "type": "string"
                    }
                  },
                  "additionalProperties": false
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "webhookEndpointId": {
            "description": "Optional webhook endpoint id for presentation callbacks.",
            "type": [
              "string",
              "null"
            ]
          },
          "attached": {
            "description": "Optional attachments included with presentation requests.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "format": {
                      "type": "string",
                      "description": "Attachment format identifier."
                    },
                    "data": {
                      "description": "Attachment payload."
                    },
                    "credential_ids": {
                      "description": "Optional credential query ids bound to this attachment.",
                      "type": "array",
                      "items": {
                        "type": "string"
                      }
                    }
                  },
                  "required": [
                    "format",
                    "data"
                  ],
                  "additionalProperties": false
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "redirectUri": {
            "description": "Optional redirect URI after presentation completion.",
            "type": [
              "string",
              "null"
            ]
          },
          "accessKeyChainId": {
            "description": "Optional key chain id for access token/auth operations.",
            "type": [
              "string",
              "null"
            ]
          },
          "readerAuth": {
            "description": "Whether reader authentication is required for mDoc requests.",
            "type": [
              "boolean",
              "null"
            ]
          }
        },
        "required": [
          "id",
          "dcql_query"
        ],
        "additionalProperties": false,
        "title": "PresentationConfigCreateDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v2/TenantConfigFile.schema.json",
    "title": "TenantConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v2/TenantConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ]
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "type": "object",
        "properties": {
          "name": {
            "default": "EUDIPLO",
            "description": "Display name of the tenant.",
            "type": "string",
            "minLength": 1
          },
          "description": {
            "description": "Optional tenant description.",
            "type": "string",
            "minLength": 1
          },
          "sessionConfig": {
            "description": "Optional tenant-specific session storage configuration.",
            "type": "object",
            "properties": {
              "ttlSeconds": {
                "description": "Session time-to-live in seconds.",
                "type": "integer",
                "minimum": 60,
                "maximum": 9007199254740991
              },
              "cleanupMode": {
                "description": "Whether to fully delete or anonymize expired sessions.",
                "type": "string",
                "enum": [
                  "full",
                  "anonymize"
                ]
              }
            },
            "additionalProperties": false
          },
          "statusListConfig": {
            "description": "Optional tenant-specific status list defaults.",
            "type": "object",
            "properties": {
              "capacity": {
                "description": "Default status list capacity.",
                "type": "integer",
                "minimum": 100,
                "maximum": 9007199254740991
              },
              "bits": {
                "description": "Bits-per-status setting (1, 2, 4, or 8).",
                "anyOf": [
                  {
                    "type": "number",
                    "const": 1
                  },
                  {
                    "type": "number",
                    "const": 2
                  },
                  {
                    "type": "number",
                    "const": 4
                  },
                  {
                    "type": "number",
                    "const": 8
                  }
                ]
              },
              "ttl": {
                "description": "JWT TTL for status list tokens in seconds.",
                "type": "integer",
                "minimum": 60,
                "maximum": 9007199254740991
              },
              "immediateUpdate": {
                "description": "Regenerate status list JWTs immediately after status updates.",
                "type": "boolean"
              },
              "enableAggregation": {
                "description": "Include aggregation_uri in generated status list JWTs.",
                "type": "boolean"
              }
            },
            "additionalProperties": false
          },
          "defaultAccessKeyChainId": {
            "description": "ID of the access key chain used where no configuration names one: presentation requests of configurations without accessKeyChainId and the signed issuer metadata. Without it, EUDIPLO picks one of the tenant's access key chains by rule.",
            "type": "string",
            "minLength": 1
          }
        },
        "required": [
          "name"
        ],
        "additionalProperties": false,
        "description": "Payload used when importing tenant metadata from config files."
      }
    },
    "required": [
      "$schema",
      "metadata",
      "spec"
    ],
    "additionalProperties": false
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v2/TrustListConfigFile.schema.json",
    "title": "TrustListConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v2/TrustListConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/TrustListCreateDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "TrustListCreateDto": {
        "type": "object",
        "properties": {
          "id": {
            "description": "Optional trust list id. If omitted, one may be generated.",
            "type": "string",
            "minLength": 1
          },
          "description": {
            "description": "Optional trust list description.",
            "type": "string"
          },
          "keyChainId": {
            "description": "Optional key chain id used to sign trust list payloads.",
            "type": "string",
            "minLength": 1
          },
          "entities": {
            "minItems": 1,
            "type": "array",
            "items": {
              "oneOf": [
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "internal",
                      "description": "`internal` references key chains of this tenant; `external` carries the certificates directly, as PEM or Base64 DER."
                    },
                    "issuerKeyChainId": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Key chain id for issuer certificate material."
                    },
                    "revocationKeyChainId": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Key chain id for revocation/status list certificate material."
                    },
                    "providerType": {
                      "description": "Provider role; defaults to attestation-provider.",
                      "type": "string",
                      "enum": [
                        "attestation-provider",
                        "wallet-provider"
                      ]
                    },
                    "info": {
                      "type": "object",
                      "properties": {
                        "name": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Display name of the trusted entity."
                        },
                        "lang": {
                          "description": "Optional language of the entity's name, postal address, contact and information URI: an IETF RFC 5646 language tag in lower case, for example en or de-at (ETSI TS 119 602 clause 6.1.4). Defaults to en. With another language, the list publishes these texts in that language and again under en with the same text, since every list supports English (clause 6.1.4); service names are published in English only.",
                          "type": "string",
                          "pattern": "^(?:(?:[a-z]{2,3}(?:-[a-z]{3}){0,3}|[a-z]{4,8})(?:-[a-z]{4})?(?:-(?:[a-z]{2}|[0-9]{3}))?(?:-(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3}))*(?:-[0-9a-wy-z](?:-[a-z0-9]{2,8})+)*(?:-x(?:-[a-z0-9]{1,8})+)?)$"
                        },
                        "locale": {
                          "description": "Optional locale identifier.",
                          "type": "string"
                        },
                        "uri": {
                          "description": "Optional absolute URI where relying parties find information about the entity, published as TEInformationURI. Write it as a URL parser serializes it, for example https://example.com/about with spaces percent-encoded.",
                          "type": "string",
                          "format": "uri"
                        },
                        "country": {
                          "description": "Optional country of the postal address: an ISO 3166-1 alpha-2 code in capital letters, with \"UK\" for the United Kingdom, \"EL\" for Greece and \"EU\" for the European Union (ETSI TS 119 602 clause 6.1.5). Defaults to EU.",
                          "type": "string",
                          "enum": [
                            "AD",
                            "AE",
                            "AF",
                            "AG",
                            "AI",
                            "AL",
                            "AM",
                            "AO",
                            "AQ",
                            "AR",
                            "AS",
                            "AT",
                            "AU",
                            "AW",
                            "AX",
                            "AZ",
                            "BA",
                            "BB",
                            "BD",
                            "BE",
                            "BF",
                            "BG",
                            "BH",
                            "BI",
                            "BJ",
                            "BL",
                            "BM",
                            "BN",
                            "BO",
                            "BQ",
                            "BR",
                            "BS",
                            "BT",
                            "BV",
                            "BW",
                            "BY",
                            "BZ",
                            "CA",
                            "CC",
                            "CD",
                            "CF",
                            "CG",
                            "CH",
                            "CI",
                            "CK",
                            "CL",
                            "CM",
                            "CN",
                            "CO",
                            "CR",
                            "CU",
                            "CV",
                            "CW",
                            "CX",
                            "CY",
                            "CZ",
                            "DE",
                            "DJ",
                            "DK",
                            "DM",
                            "DO",
                            "DZ",
                            "EC",
                            "EE",
                            "EG",
                            "EH",
                            "EL",
                            "ER",
                            "ES",
                            "ET",
                            "EU",
                            "FI",
                            "FJ",
                            "FK",
                            "FM",
                            "FO",
                            "FR",
                            "GA",
                            "GD",
                            "GE",
                            "GF",
                            "GG",
                            "GH",
                            "GI",
                            "GL",
                            "GM",
                            "GN",
                            "GP",
                            "GQ",
                            "GS",
                            "GT",
                            "GU",
                            "GW",
                            "GY",
                            "HK",
                            "HM",
                            "HN",
                            "HR",
                            "HT",
                            "HU",
                            "ID",
                            "IE",
                            "IL",
                            "IM",
                            "IN",
                            "IO",
                            "IQ",
                            "IR",
                            "IS",
                            "IT",
                            "JE",
                            "JM",
                            "JO",
                            "JP",
                            "KE",
                            "KG",
                            "KH",
                            "KI",
                            "KM",
                            "KN",
                            "KP",
                            "KR",
                            "KW",
                            "KY",
                            "KZ",
                            "LA",
                            "LB",
                            "LC",
                            "LI",
                            "LK",
                            "LR",
                            "LS",
                            "LT",
                            "LU",
                            "LV",
                            "LY",
                            "MA",
                            "MC",
                            "MD",
                            "ME",
                            "MF",
                            "MG",
                            "MH",
                            "MK",
                            "ML",
                            "MM",
                            "MN",
                            "MO",
                            "MP",
                            "MQ",
                            "MR",
                            "MS",
                            "MT",
                            "MU",
                            "MV",
                            "MW",
                            "MX",
                            "MY",
                            "MZ",
                            "NA",
                            "NC",
                            "NE",
                            "NF",
                            "NG",
                            "NI",
                            "NL",
                            "NO",
                            "NP",
                            "NR",
                            "NU",
                            "NZ",
                            "OM",
                            "PA",
                            "PE",
                            "PF",
                            "PG",
                            "PH",
                            "PK",
                            "PL",
                            "PM",
                            "PN",
                            "PR",
                            "PS",
                            "PT",
                            "PW",
                            "PY",
                            "QA",
                            "RE",
                            "RO",
                            "RS",
                            "RU",
                            "RW",
                            "SA",
                            "SB",
                            "SC",
                            "SD",
                            "SE",
                            "SG",
                            "SH",
                            "SI",
                            "SJ",
                            "SK",
                            "SL",
                            "SM",
                            "SN",
                            "SO",
                            "SR",
                            "SS",
                            "ST",
                            "SV",
                            "SX",
                            "SY",
                            "SZ",
                            "TC",
                            "TD",
                            "TF",
                            "TG",
                            "TH",
                            "TJ",
                            "TK",
                            "TL",
                            "TM",
                            "TN",
                            "TO",
                            "TR",
                            "TT",
                            "TV",
                            "TW",
                            "TZ",
                            "UA",
                            "UG",
                            "UK",
                            "UM",
                            "US",
                            "UY",
                            "UZ",
                            "VA",
                            "VC",
                            "VE",
                            "VG",
                            "VI",
                            "VN",
                            "VU",
                            "WF",
                            "WS",
                            "YE",
                            "YT",
                            "ZA",
                            "ZM",
                            "ZW"
                          ]
                        },
                        "locality": {
                          "description": "Optional locality or city.",
                          "type": "string"
                        },
                        "postalCode": {
                          "description": "Optional postal code.",
                          "type": "string"
                        },
                        "streetAddress": {
                          "description": "Optional street address.",
                          "type": "string"
                        },
                        "contactUri": {
                          "type": "string",
                          "pattern": "^(?:mailto:)?[A-Za-z0-9!$'*+_~-]+(?:\\.[A-Za-z0-9!$'*+_~-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$",
                          "description": "E-mail address of the entity, for example info@example.com or mailto:info@example.com, published as a mailto: URI in TEElectronicAddress (ETSI TS 119 602 clause 6.5.3.2). Use ASCII characters; write an internationalized domain in its xn-- form."
                        },
                        "website": {
                          "type": "string",
                          "pattern": "^https?:\\/\\/[^\\s/?#]+(?:[/?#]\\S*)?$",
                          "description": "Web site of the entity, an absolute http or https URI published in TEElectronicAddress (ETSI TS 119 602 clause 6.5.3.2). Write it as a URL parser serializes it, for example https://example.com/."
                        },
                        "phone": {
                          "description": "Optional telephone number of the entity in international form, for example +49-30-1234567 or tel:+49-30-1234567, published as a tel: URI in TEElectronicAddress (ETSI TS 119 602 clause 6.5.3.2).",
                          "type": "string",
                          "pattern": "^(?:tel:)?\\+(?:[0-9][().-]?){2,14}[0-9]$"
                        }
                      },
                      "required": [
                        "name",
                        "contactUri",
                        "website"
                      ],
                      "additionalProperties": false,
                      "description": "Entity metadata."
                    }
                  },
                  "required": [
                    "type",
                    "issuerKeyChainId",
                    "revocationKeyChainId",
                    "info"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "external",
                      "description": "`internal` references key chains of this tenant; `external` carries the certificates directly, as PEM or Base64 DER."
                    },
                    "issuerCertPem": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Issuer certificate as PEM or Base64 DER."
                    },
                    "revocationCertPem": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Revocation/status certificate as PEM or Base64 DER."
                    },
                    "providerType": {
                      "description": "Provider role; defaults to attestation-provider.",
                      "type": "string",
                      "enum": [
                        "attestation-provider",
                        "wallet-provider"
                      ]
                    },
                    "info": {
                      "type": "object",
                      "properties": {
                        "name": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Display name of the trusted entity."
                        },
                        "lang": {
                          "description": "Optional language of the entity's name, postal address, contact and information URI: an IETF RFC 5646 language tag in lower case, for example en or de-at (ETSI TS 119 602 clause 6.1.4). Defaults to en. With another language, the list publishes these texts in that language and again under en with the same text, since every list supports English (clause 6.1.4); service names are published in English only.",
                          "type": "string",
                          "pattern": "^(?:(?:[a-z]{2,3}(?:-[a-z]{3}){0,3}|[a-z]{4,8})(?:-[a-z]{4})?(?:-(?:[a-z]{2}|[0-9]{3}))?(?:-(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3}))*(?:-[0-9a-wy-z](?:-[a-z0-9]{2,8})+)*(?:-x(?:-[a-z0-9]{1,8})+)?)$"
                        },
                        "locale": {
                          "description": "Optional locale identifier.",
                          "type": "string"
                        },
                        "uri": {
                          "description": "Optional absolute URI where relying parties find information about the entity, published as TEInformationURI. Write it as a URL parser serializes it, for example https://example.com/about with spaces percent-encoded.",
                          "type": "string",
                          "format": "uri"
                        },
                        "country": {
                          "description": "Optional country of the postal address: an ISO 3166-1 alpha-2 code in capital letters, with \"UK\" for the United Kingdom, \"EL\" for Greece and \"EU\" for the European Union (ETSI TS 119 602 clause 6.1.5). Defaults to EU.",
                          "type": "string",
                          "enum": [
                            "AD",
                            "AE",
                            "AF",
                            "AG",
                            "AI",
                            "AL",
                            "AM",
                            "AO",
                            "AQ",
                            "AR",
                            "AS",
                            "AT",
                            "AU",
                            "AW",
                            "AX",
                            "AZ",
                            "BA",
                            "BB",
                            "BD",
                            "BE",
                            "BF",
                            "BG",
                            "BH",
                            "BI",
                            "BJ",
                            "BL",
                            "BM",
                            "BN",
                            "BO",
                            "BQ",
                            "BR",
                            "BS",
                            "BT",
                            "BV",
                            "BW",
                            "BY",
                            "BZ",
                            "CA",
                            "CC",
                            "CD",
                            "CF",
                            "CG",
                            "CH",
                            "CI",
                            "CK",
                            "CL",
                            "CM",
                            "CN",
                            "CO",
                            "CR",
                            "CU",
                            "CV",
                            "CW",
                            "CX",
                            "CY",
                            "CZ",
                            "DE",
                            "DJ",
                            "DK",
                            "DM",
                            "DO",
                            "DZ",
                            "EC",
                            "EE",
                            "EG",
                            "EH",
                            "EL",
                            "ER",
                            "ES",
                            "ET",
                            "EU",
                            "FI",
                            "FJ",
                            "FK",
                            "FM",
                            "FO",
                            "FR",
                            "GA",
                            "GD",
                            "GE",
                            "GF",
                            "GG",
                            "GH",
                            "GI",
                            "GL",
                            "GM",
                            "GN",
                            "GP",
                            "GQ",
                            "GS",
                            "GT",
                            "GU",
                            "GW",
                            "GY",
                            "HK",
                            "HM",
                            "HN",
                            "HR",
                            "HT",
                            "HU",
                            "ID",
                            "IE",
                            "IL",
                            "IM",
                            "IN",
                            "IO",
                            "IQ",
                            "IR",
                            "IS",
                            "IT",
                            "JE",
                            "JM",
                            "JO",
                            "JP",
                            "KE",
                            "KG",
                            "KH",
                            "KI",
                            "KM",
                            "KN",
                            "KP",
                            "KR",
                            "KW",
                            "KY",
                            "KZ",
                            "LA",
                            "LB",
                            "LC",
                            "LI",
                            "LK",
                            "LR",
                            "LS",
                            "LT",
                            "LU",
                            "LV",
                            "LY",
                            "MA",
                            "MC",
                            "MD",
                            "ME",
                            "MF",
                            "MG",
                            "MH",
                            "MK",
                            "ML",
                            "MM",
                            "MN",
                            "MO",
                            "MP",
                            "MQ",
                            "MR",
                            "MS",
                            "MT",
                            "MU",
                            "MV",
                            "MW",
                            "MX",
                            "MY",
                            "MZ",
                            "NA",
                            "NC",
                            "NE",
                            "NF",
                            "NG",
                            "NI",
                            "NL",
                            "NO",
                            "NP",
                            "NR",
                            "NU",
                            "NZ",
                            "OM",
                            "PA",
                            "PE",
                            "PF",
                            "PG",
                            "PH",
                            "PK",
                            "PL",
                            "PM",
                            "PN",
                            "PR",
                            "PS",
                            "PT",
                            "PW",
                            "PY",
                            "QA",
                            "RE",
                            "RO",
                            "RS",
                            "RU",
                            "RW",
                            "SA",
                            "SB",
                            "SC",
                            "SD",
                            "SE",
                            "SG",
                            "SH",
                            "SI",
                            "SJ",
                            "SK",
                            "SL",
                            "SM",
                            "SN",
                            "SO",
                            "SR",
                            "SS",
                            "ST",
                            "SV",
                            "SX",
                            "SY",
                            "SZ",
                            "TC",
                            "TD",
                            "TF",
                            "TG",
                            "TH",
                            "TJ",
                            "TK",
                            "TL",
                            "TM",
                            "TN",
                            "TO",
                            "TR",
                            "TT",
                            "TV",
                            "TW",
                            "TZ",
                            "UA",
                            "UG",
                            "UK",
                            "UM",
                            "US",
                            "UY",
                            "UZ",
                            "VA",
                            "VC",
                            "VE",
                            "VG",
                            "VI",
                            "VN",
                            "VU",
                            "WF",
                            "WS",
                            "YE",
                            "YT",
                            "ZA",
                            "ZM",
                            "ZW"
                          ]
                        },
                        "locality": {
                          "description": "Optional locality or city.",
                          "type": "string"
                        },
                        "postalCode": {
                          "description": "Optional postal code.",
                          "type": "string"
                        },
                        "streetAddress": {
                          "description": "Optional street address.",
                          "type": "string"
                        },
                        "contactUri": {
                          "type": "string",
                          "pattern": "^(?:mailto:)?[A-Za-z0-9!$'*+_~-]+(?:\\.[A-Za-z0-9!$'*+_~-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$",
                          "description": "E-mail address of the entity, for example info@example.com or mailto:info@example.com, published as a mailto: URI in TEElectronicAddress (ETSI TS 119 602 clause 6.5.3.2). Use ASCII characters; write an internationalized domain in its xn-- form."
                        },
                        "website": {
                          "type": "string",
                          "pattern": "^https?:\\/\\/[^\\s/?#]+(?:[/?#]\\S*)?$",
                          "description": "Web site of the entity, an absolute http or https URI published in TEElectronicAddress (ETSI TS 119 602 clause 6.5.3.2). Write it as a URL parser serializes it, for example https://example.com/."
                        },
                        "phone": {
                          "description": "Optional telephone number of the entity in international form, for example +49-30-1234567 or tel:+49-30-1234567, published as a tel: URI in TEElectronicAddress (ETSI TS 119 602 clause 6.5.3.2).",
                          "type": "string",
                          "pattern": "^(?:tel:)?\\+(?:[0-9][().-]?){2,14}[0-9]$"
                        }
                      },
                      "required": [
                        "name",
                        "contactUri",
                        "website"
                      ],
                      "additionalProperties": false,
                      "description": "Entity metadata."
                    }
                  },
                  "required": [
                    "type",
                    "issuerCertPem",
                    "revocationCertPem",
                    "info"
                  ],
                  "additionalProperties": false
                }
              ]
            },
            "description": "One or more entities included in this trust list."
          },
          "data": {
            "description": "Optional additional custom payload data.",
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {}
          }
        },
        "required": [
          "entities"
        ],
        "additionalProperties": false,
        "title": "TrustListCreateDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v2/WebhookEndpointConfigFile.schema.json",
    "title": "WebhookEndpointConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v2/WebhookEndpointConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CreateWebhookEndpointDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CreateWebhookEndpointDto": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Unique webhook endpoint identifier."
          },
          "name": {
            "type": "string",
            "minLength": 1,
            "description": "Display name of the webhook endpoint."
          },
          "description": {
            "anyOf": [
              {
                "type": "string",
                "minLength": 1
              },
              {
                "type": "null"
              }
            ],
            "description": "Optional webhook endpoint description."
          },
          "url": {
            "type": "string",
            "format": "uri",
            "description": "Destination URL for webhook delivery."
          },
          "auth": {
            "oneOf": [
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "none",
                    "description": "Disable webhook authentication."
                  }
                },
                "required": [
                  "type"
                ],
                "additionalProperties": false,
                "description": "No webhook authentication variant."
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "apiKey",
                    "description": "Use API key authentication for webhook requests."
                  },
                  "config": {
                    "type": "object",
                    "properties": {
                      "headerName": {
                        "type": "string",
                        "minLength": 1,
                        "description": "HTTP header name for the API key."
                      },
                      "value": {
                        "type": "string",
                        "minLength": 1,
                        "description": "API key value sent with webhook requests."
                      }
                    },
                    "required": [
                      "headerName",
                      "value"
                    ],
                    "additionalProperties": false,
                    "description": "API key webhook authentication settings."
                  }
                },
                "required": [
                  "type",
                  "config"
                ],
                "additionalProperties": false,
                "description": "API key webhook authentication variant."
              }
            ],
            "description": "Authentication configuration applied to outgoing webhook requests."
          },
          "events": {
            "anyOf": [
              {
                "minItems": 1,
                "maxItems": 7,
                "type": "array",
                "items": {
                  "type": "string",
                  "enum": [
                    "presentation.result",
                    "credential.notification",
                    "session.cancelled",
                    "credentials.revoked",
                    "session.fetched",
                    "session.expired",
                    "credentials.status_changed"
                  ]
                },
                "description": "Events sent to this webhook: presentation.result, credential.notification, session.cancelled, credentials.revoked, session.fetched, session.expired, credentials.status_changed. When omitted, all except session.fetched, session.expired and credentials.status_changed. Without presentation.result, the result of a presentation is not sent and the wallet gets no redirect URI from it."
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "id",
          "name",
          "url",
          "auth"
        ],
        "additionalProperties": false,
        "title": "CreateWebhookEndpointDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v3/ClientConfigFile.schema.json",
    "title": "ClientConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v3/ClientConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CreateClientDto"
          },
          {
            "type": "object",
            "required": [
              "clientId"
            ],
            "properties": {
              "clientId": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CreateClientDto": {
        "type": "object",
        "properties": {
          "clientId": {
            "type": "string",
            "minLength": 1,
            "pattern": "^[A-Za-z0-9._:-]+$",
            "description": "Unique client identifier."
          },
          "secret": {
            "description": "Optional client secret for confidential clients.",
            "type": "string",
            "minLength": 1
          },
          "description": {
            "description": "Optional human-readable client description.",
            "type": "string",
            "minLength": 1
          },
          "roles": {
            "minItems": 1,
            "type": "array",
            "items": {
              "type": "string",
              "enum": [
                "presentation:manage",
                "presentation:request",
                "presentation:read",
                "issuance:manage",
                "issuance:offer",
                "issuance:read",
                "clients:manage",
                "users:manage",
                "tenants:manage",
                "tenant:admin",
                "registrar:manage",
                "audit:read",
                "sessions:read",
                "credentials:status",
                "keys:manage",
                "keys:export"
              ]
            },
            "description": "Roles assigned to the client. At least one role is required."
          },
          "allowedPresentationConfigs": {
            "description": "Optional allow-list of presentation config ids this client can use. Absent or null: all of them; an empty list: none.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "allowedIssuanceConfigs": {
            "description": "Optional allow-list of issuance config ids this client can use. Absent or null: all of them; an empty list: none.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "clientId",
          "roles"
        ],
        "additionalProperties": false,
        "title": "CreateClientDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v3/CredentialConfigFile.schema.json",
    "title": "CredentialConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v3/CredentialConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CredentialConfigCreate"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CredentialConfigCreate": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Credential configuration identifier."
          },
          "description": {
            "description": "Optional description for operators and tooling.",
            "type": [
              "string",
              "null"
            ]
          },
          "config": {
            "type": "object",
            "properties": {
              "format": {
                "type": "string",
                "enum": [
                  "mso_mdoc",
                  "dc+sd-jwt"
                ],
                "description": "Credential format emitted by this configuration."
              },
              "display": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "locale": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Locale tag for the display entry."
                    },
                    "name": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Human-readable field name."
                    },
                    "description": {
                      "description": "Optional field description for this locale.",
                      "type": "string"
                    },
                    "background_color": {
                      "description": "Optional background color for card-style rendering.",
                      "type": "string"
                    },
                    "text_color": {
                      "description": "Optional text color for card-style rendering.",
                      "type": "string"
                    },
                    "background_image": {
                      "description": "Optional background image.",
                      "type": "object",
                      "properties": {
                        "uri": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Image URI."
                        }
                      },
                      "required": [
                        "uri"
                      ],
                      "additionalProperties": false
                    },
                    "logo": {
                      "description": "Optional logo image.",
                      "type": "object",
                      "properties": {
                        "uri": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Image URI."
                        }
                      },
                      "required": [
                        "uri"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "required": [
                    "locale",
                    "name"
                  ],
                  "additionalProperties": false
                },
                "description": "Display metadata shown by wallets."
              },
              "scope": {
                "description": "Optional OAuth scope associated with this credential type.",
                "type": "string"
              },
              "docType": {
                "description": "Optional mDoc document type.",
                "type": "string"
              },
              "keyAttestationsRequired": {
                "description": "Optional key attestation requirements.",
                "type": "object",
                "properties": {
                  "key_storage": {
                    "description": "Required key storage attestations.",
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "user_authentication": {
                    "description": "Required user authentication attestations.",
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  }
                },
                "additionalProperties": false
              },
              "proofTypesSupported": {
                "description": "Supported proof types for issuance requests.",
                "type": "array",
                "items": {
                  "type": "string",
                  "enum": [
                    "jwt",
                    "attestation"
                  ]
                }
              },
              "credentialReusePolicy": {
                "description": "Optional PID/EAA reuse policy published in credential metadata.",
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1
                  },
                  "options": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "details": {
                          "minItems": 1,
                          "type": "array",
                          "items": {
                            "type": "string",
                            "enum": [
                              "once_only",
                              "limited_time",
                              "limited-time",
                              "rotating-batch",
                              "per-relying-party"
                            ]
                          }
                        },
                        "batch_size": {
                          "type": "integer",
                          "minimum": 2,
                          "maximum": 9007199254740991
                        },
                        "reissue_trigger_unused": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 9007199254740991
                        },
                        "reissue_trigger_lifetime_left": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 9007199254740991
                        }
                      },
                      "required": [
                        "details"
                      ],
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "id"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "format",
              "display"
            ],
            "additionalProperties": false,
            "description": "Issuer metadata-facing credential configuration."
          },
          "fields": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/CredentialConfigCreate/$defs/__schema0"
            },
            "description": "Claim field definitions for credential issuance."
          },
          "attributeProviderId": {
            "description": "Optional attribute provider id used to resolve claim values.",
            "type": [
              "string",
              "null"
            ]
          },
          "webhookEndpointId": {
            "description": "Not used for notifications: they go to the webhook endpoint of the offer.",
            "type": [
              "string",
              "null"
            ]
          },
          "vct": {
            "description": "Optional VCT value or structured VCT metadata.",
            "anyOf": [
              {
                "type": "string"
              },
              {
                "type": "object",
                "properties": {
                  "vct": {
                    "description": "VCT identifier.",
                    "type": "string"
                  },
                  "name": {
                    "description": "Human-readable VCT name.",
                    "type": "string"
                  },
                  "description": {
                    "description": "Optional VCT description.",
                    "type": "string"
                  },
                  "extends": {
                    "description": "Optional base VCT reference.",
                    "type": "string"
                  },
                  "extends#integrity": {
                    "description": "Integrity hash for the extends reference.",
                    "type": "string"
                  },
                  "schema_uri": {
                    "description": "Optional schema URI for the VCT.",
                    "type": "string"
                  },
                  "schema_uri#integrity": {
                    "description": "Integrity hash for schema_uri.",
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "keyBinding": {
            "description": "Enable key binding requirements.",
            "type": "boolean"
          },
          "keyChainId": {
            "description": "Optional key chain id used for credential signing.",
            "type": "string",
            "minLength": 1
          },
          "statusManagement": {
            "description": "Enable status management for issued credentials.",
            "type": "boolean"
          },
          "activeCredentials": {
            "description": "Optional issuer-side policy limiting simultaneously active credentials per subject. Requires statusManagement.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "enabled": {
                    "type": "boolean",
                    "description": "Ensure a subject has at most one active credential of this configuration."
                  },
                  "tracking": {
                    "description": "How the subject's active credential set is tracked. Only 'internal' (pseudonymous, issuer-side) is currently supported.",
                    "type": "string",
                    "enum": [
                      "internal"
                    ]
                  }
                },
                "required": [
                  "enabled"
                ],
                "additionalProperties": false,
                "description": "Issuer-side policy limiting the number of simultaneously active credentials per subject."
              },
              {
                "type": "null"
              }
            ]
          },
          "iaeActions": {
            "description": "Interactive authorization steps (a presentation or a web flow) that the wallet completes, in order, before the credential is issued.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "oneOf": [
                    {
                      "type": "object",
                      "properties": {
                        "type": {
                          "type": "string",
                          "const": "openid4vp_presentation",
                          "description": "Trigger an OpenID4VP presentation action."
                        },
                        "label": {
                          "description": "Optional UI label for the action.",
                          "type": "string"
                        },
                        "presentationConfigId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Presentation configuration id to execute."
                        }
                      },
                      "required": [
                        "type",
                        "presentationConfigId"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "type": {
                          "type": "string",
                          "const": "redirect_to_web",
                          "description": "Trigger a redirect-to-web action."
                        },
                        "label": {
                          "description": "Optional UI label for the action.",
                          "type": "string"
                        },
                        "url": {
                          "type": "string",
                          "format": "uri",
                          "description": "Destination URL for the redirect action."
                        },
                        "callbackUrl": {
                          "description": "Optional callback URL after redirect completion.",
                          "type": "string",
                          "format": "uri"
                        },
                        "description": {
                          "description": "Optional action description.",
                          "type": "string"
                        }
                      },
                      "required": [
                        "type",
                        "url"
                      ],
                      "additionalProperties": false
                    }
                  ],
                  "description": "In-app experience action definitions."
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "sdJwtTrustFormat": {
            "description": "Trust format used for SD-JWT verification metadata.",
            "anyOf": [
              {
                "type": "string",
                "enum": [
                  "x5c",
                  "federation"
                ]
              },
              {
                "type": "null"
              }
            ]
          },
          "lifeTime": {
            "description": "Credential lifetime in seconds.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "schemaMeta": {
            "description": "Optional schema metadata and trust bindings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "id": {
                    "description": "Optional schema metadata identifier.",
                    "type": "string"
                  },
                  "name": {
                    "description": "Optional schema metadata name.",
                    "type": "string"
                  },
                  "version": {
                    "type": "string",
                    "description": "Schema metadata version."
                  },
                  "rulebookURI": {
                    "description": "Optional rulebook URI reference.",
                    "type": "string"
                  },
                  "attestationLoS": {
                    "type": "string",
                    "enum": [
                      "iso_18045_high",
                      "iso_18045_moderate",
                      "iso_18045_enhanced-basic",
                      "iso_18045_basic"
                    ],
                    "description": "Assurance level for attestation requirements."
                  },
                  "bindingType": {
                    "type": "string",
                    "enum": [
                      "claim",
                      "key",
                      "biometric",
                      "none"
                    ],
                    "description": "Subject binding type."
                  },
                  "schemaURIs": {
                    "description": "Optional schema URI entries.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "credentialConfigId": {
                          "description": "Optional credential configuration id this schema URI applies to.",
                          "type": "string"
                        },
                        "format": {
                          "description": "Optional credential format for this schema URI.",
                          "type": "string"
                        },
                        "uri": {
                          "description": "Schema URI reference.",
                          "type": "string"
                        },
                        "meta": {
                          "description": "Optional metadata attached to the schema URI.",
                          "type": "object",
                          "propertyNames": {
                            "type": "string"
                          },
                          "additionalProperties": {}
                        }
                      },
                      "additionalProperties": false
                    }
                  },
                  "trustedAuthorities": {
                    "description": "Optional trusted authority entries.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "trustListId": {
                          "description": "Optional trust list id.",
                          "type": "string"
                        },
                        "frameworkType": {
                          "description": "Trust framework type. `x509` takes a root certificate in `value` and no `verificationMethod`.",
                          "type": "string",
                          "enum": [
                            "aki",
                            "etsi_tl",
                            "openid_federation",
                            "x509"
                          ]
                        },
                        "value": {
                          "description": "Framework-specific authority value, for example the trust list URL for `etsi_tl` or the root certificate (base64 DER or PEM) for `x509`.",
                          "type": "string"
                        },
                        "verificationMethod": {
                          "description": "Verification method descriptor.",
                          "anyOf": [
                            {
                              "type": "object",
                              "propertyNames": {
                                "type": "string"
                              },
                              "additionalProperties": {}
                            },
                            {
                              "type": "string"
                            }
                          ]
                        }
                      },
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "version",
                  "attestationLoS",
                  "bindingType"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "embeddedDisclosurePolicy": {
            "description": "Optional embedded disclosure policy.",
            "anyOf": [
              {
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "attestationBased",
                        "description": "Attestation-based policy discriminator."
                      },
                      "values": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "properties": {
                            "claims": {
                              "description": "Claims constraints considered by policy evaluation.",
                              "type": "array",
                              "items": {}
                            },
                            "credentials": {
                              "type": "array",
                              "items": {},
                              "description": "Credential constraints considered by policy evaluation."
                            },
                            "credential_sets": {
                              "description": "Optional credential set constraints.",
                              "type": "array",
                              "items": {}
                            }
                          },
                          "required": [
                            "credentials"
                          ],
                          "additionalProperties": false
                        },
                        "description": "Attestation requirements used for policy enforcement."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "none",
                        "description": "No disclosure policy enforcement."
                      }
                    },
                    "required": [
                      "policy"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "allowList",
                        "description": "Allow-list based policy discriminator."
                      },
                      "values": {
                        "type": "array",
                        "items": {
                          "type": "string"
                        },
                        "description": "Allowed values for policy checks."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "rootOfTrust",
                        "description": "Root-of-trust policy discriminator."
                      },
                      "values": {
                        "type": "string",
                        "description": "Root-of-trust identifier or reference."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "Embedded disclosure policy configuration."
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "id",
          "config",
          "fields"
        ],
        "additionalProperties": false,
        "description": "Payload for creating credential issuance configuration.",
        "$defs": {
          "__schema0": {
            "type": "object",
            "properties": {
              "path": {
                "type": "array",
                "items": {
                  "type": [
                    "string",
                    "number",
                    "null"
                  ]
                },
                "description": "Path to this claim inside the credential payload."
              },
              "type": {
                "type": "string",
                "enum": [
                  "string",
                  "number",
                  "integer",
                  "boolean",
                  "object",
                  "array"
                ],
                "description": "Data type of the claim value."
              },
              "defaultValue": {
                "description": "Optional default value for this field."
              },
              "mandatory": {
                "description": "Whether the field is required at issuance time.",
                "type": "boolean"
              },
              "disclosable": {
                "description": "Whether the claim is selectively disclosable.",
                "type": "boolean"
              },
              "namespace": {
                "description": "Optional namespace for claim grouping.",
                "type": "string"
              },
              "display": {
                "description": "Localized display metadata for this field.",
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "locale": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Locale tag for the display entry."
                    },
                    "name": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Human-readable field name."
                    },
                    "description": {
                      "description": "Optional field description for this locale.",
                      "type": "string"
                    }
                  },
                  "required": [
                    "locale",
                    "name"
                  ],
                  "additionalProperties": false
                }
              },
              "constraints": {
                "description": "Optional JSON Schema 2020-12 validation keywords for the claim value. Only the JSON Schema keywords listed under Constraints in the claims documentation are accepted (validation keywords such as pattern, minLength or enum, subschemas such as items or properties, and annotations); other keys, such as format or $ref, are refused.",
                "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
              },
              "children": {
                "description": "Nested child claim definitions for object or array fields.",
                "type": "array",
                "items": {
                  "$ref": "#/$defs/CredentialConfigCreate/$defs/__schema0"
                }
              }
            },
            "required": [
              "path",
              "type"
            ],
            "additionalProperties": false
          },
          "ClaimConstraints": {
            "type": "object",
            "properties": {
              "type": {},
              "enum": {},
              "const": {},
              "multipleOf": {},
              "maximum": {},
              "exclusiveMaximum": {},
              "minimum": {},
              "exclusiveMinimum": {},
              "maxLength": {},
              "minLength": {},
              "pattern": {},
              "maxItems": {},
              "minItems": {},
              "uniqueItems": {},
              "maxContains": {},
              "minContains": {},
              "maxProperties": {},
              "minProperties": {},
              "required": {},
              "dependentRequired": {},
              "title": {},
              "description": {},
              "default": {},
              "examples": {},
              "deprecated": {},
              "readOnly": {},
              "writeOnly": {},
              "$comment": {},
              "items": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "contains": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "additionalProperties": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "propertyNames": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "not": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "if": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "then": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "else": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "unevaluatedItems": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "unevaluatedProperties": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "prefixItems": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "allOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "anyOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "oneOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "properties": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "patternProperties": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "dependentSchemas": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              }
            },
            "additionalProperties": false
          }
        },
        "title": "CredentialConfigCreate"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v3/IssuanceConfigFile.schema.json",
    "title": "IssuanceConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v3/IssuanceConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "$ref": "#/$defs/IssuanceConfig"
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "IssuanceConfig": {
        "type": "object",
        "properties": {
          "batchSize": {
            "description": "Optional issuance batch size.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "dPopRequired": {
            "description": "Require DPoP proofs for issuance endpoints.",
            "type": "boolean"
          },
          "walletAttestationRequired": {
            "description": "Default wallet attestation requirement for managed authorization servers.",
            "type": "boolean"
          },
          "walletProviderTrustLists": {
            "description": "Shared wallet provider trust lists for key attestations and default authorization server wallet authentication.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "trustListId": {
                  "type": "string",
                  "minLength": 1
                },
                "url": {
                  "description": "URL of the wallet provider trust list.",
                  "type": "string",
                  "format": "uri"
                },
                "verifierKey": {
                  "description": "Optional verifier key material used for trust list verification.",
                  "type": "object",
                  "propertyNames": {
                    "type": "string"
                  },
                  "additionalProperties": {}
                },
                "verifierKeyPem": {
                  "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                  "type": "string",
                  "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                },
                "verifierX509Der": {
                  "description": "Optional verifier certificate in DER/base64 form.",
                  "type": "string"
                }
              },
              "additionalProperties": false
            }
          },
          "signingKeyId": {
            "description": "Default signing key chain id for credential issuance.",
            "type": "string",
            "minLength": 1
          },
          "authorizationServers": {
            "minItems": 1,
            "type": "array",
            "items": {
              "oneOf": [
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "external",
                      "description": "Use an externally managed authorization server."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "issuer": {
                      "type": "string",
                      "format": "uri",
                      "description": "Issuer URL for the external authorization server."
                    },
                    "sessionBinding": {
                      "description": "Explicit mapping from an external access-token claim to an existing issuance session.",
                      "type": "object",
                      "properties": {
                        "method": {
                          "type": "string",
                          "const": "access_token_claim",
                          "description": "Read the correlation value from a configured access-token claim."
                        },
                        "claim": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Claim name that contains the issuance-session correlation value."
                        }
                      },
                      "required": [
                        "method",
                        "claim"
                      ],
                      "additionalProperties": false
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "issuer"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "oid4vp",
                      "description": "Use OID4VP-based authorization server chaining."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "presentationConfigId": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Presentation configuration id used during authorization."
                    },
                    "immediateWalletRedirect": {
                      "description": "Redirect wallets immediately after authorization response creation.",
                      "type": "boolean"
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "presentationConfigId"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "chained",
                      "description": "Use upstream OIDC as authorization source."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "upstream": {
                      "type": "object",
                      "properties": {
                        "issuer": {
                          "type": "string",
                          "format": "uri",
                          "description": "Upstream OIDC issuer URL."
                        },
                        "clientId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Client id for upstream OIDC authentication."
                        },
                        "clientSecret": {
                          "description": "Optional client secret for upstream OIDC authentication.",
                          "type": "string",
                          "minLength": 1
                        },
                        "scopes": {
                          "description": "Optional scopes requested from the upstream issuer.",
                          "type": "array",
                          "items": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "required": [
                        "issuer",
                        "clientId"
                      ],
                      "additionalProperties": false,
                      "description": "Upstream OIDC connection settings."
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "upstream"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "built-in",
                      "description": "Use EUDIPLO built-in authorization server."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id"
                  ],
                  "additionalProperties": false
                }
              ],
              "description": "Supported authorization server configurations."
            },
            "description": "Configured authorization server entries."
          },
          "federation": {
            "description": "Optional OpenID Federation settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "role": {
                    "description": "Federation role for this issuer.",
                    "type": "string",
                    "enum": [
                      "trust_anchor",
                      "intermediate",
                      "leaf"
                    ]
                  },
                  "mode": {
                    "description": "Federation operation mode.",
                    "type": "string",
                    "enum": [
                      "federation-only",
                      "hybrid"
                    ]
                  },
                  "entityId": {
                    "description": "Optional local federation entity id.",
                    "type": "string"
                  },
                  "enforceSigningPolicy": {
                    "description": "Enforce strict signing policy checks.",
                    "type": "boolean"
                  },
                  "cacheTtlSeconds": {
                    "description": "Cache time-to-live for federation metadata in seconds.",
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 9007199254740991
                  },
                  "trustAnchors": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "entityId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Federation trust anchor entity id."
                        },
                        "entityConfigurationUri": {
                          "type": "string",
                          "format": "uri",
                          "description": "Entity configuration URI for the trust anchor."
                        }
                      },
                      "required": [
                        "entityId",
                        "entityConfigurationUri"
                      ],
                      "additionalProperties": false
                    },
                    "description": "Federation trust anchors."
                  }
                },
                "required": [
                  "trustAnchors"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "registrationCertificate": {
            "description": "Optional registration certificate settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "enabled": {
                    "description": "Enable issuer registration certificate support.",
                    "type": "boolean"
                  },
                  "mode": {
                    "description": "How registration certificate data is provided.",
                    "type": "string",
                    "enum": [
                      "import",
                      "generate"
                    ]
                  },
                  "jwt": {
                    "description": "Optional registration certificate JWT when using import mode.",
                    "type": "string"
                  },
                  "privacyPolicy": {
                    "description": "Optional privacy policy URI.",
                    "type": "string"
                  },
                  "supportUri": {
                    "description": "Optional support URI.",
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "display": {
            "description": "Localized issuer metadata shown to wallets.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "name": {
                  "description": "Issuer display name.",
                  "type": "string"
                },
                "locale": {
                  "description": "Locale tag for this display entry.",
                  "type": "string"
                },
                "logo": {
                  "description": "Optional issuer logo metadata.",
                  "type": "object",
                  "properties": {
                    "uri": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Logo URI."
                    },
                    "alt_text": {
                      "description": "Optional localized alternative text.",
                      "type": "string"
                    }
                  },
                  "required": [
                    "uri"
                  ],
                  "additionalProperties": {}
                }
              },
              "additionalProperties": {}
            }
          },
          "notificationEndpointEnabled": {
            "description": "Whether the OID4VCI notification endpoint is exposed for this issuance configuration.",
            "type": "boolean"
          },
          "credentialResponseEncryption": {
            "description": "Enable encrypted credential responses.",
            "type": "boolean"
          },
          "credentialRequestEncryption": {
            "description": "Require encrypted credential requests.",
            "type": "boolean"
          },
          "txCodeMaxAttempts": {
            "description": "Maximum verification attempts for transaction codes. Null resets to defaults.",
            "anyOf": [
              {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          },
          "offerLifetimeSeconds": {
            "description": "Default lifetime of credential offers in seconds. Can be overridden per offer request. Null or unset: offers do not expire.",
            "anyOf": [
              {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "authorizationServers"
        ],
        "additionalProperties": false,
        "title": "IssuanceConfig"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v3/KeyChainConfigFile.schema.json",
    "title": "KeyChainConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v3/KeyChainConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ]
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "description": {
            "type": "string"
          },
          "usageType": {
            "type": "string",
            "enum": [
              "access",
              "attestation",
              "trustList",
              "statusList",
              "federation",
              "encrypt"
            ]
          },
          "type": {
            "description": "Key chain type. For a `private-jwk` key source without `activeJwk`, `standalone` makes `jwk` the signing key and `crt` its chain, leaf first; `internalChain` makes `jwk` a CA key and the last `crt` entry its CA certificate (created if `crt` is omitted), and the import generates a new signing key with a certificate issued by it. Without `type`, `jwk` is a CA key only if `rotationPolicy.enabled` is true and `crt` is not a single self-signed certificate that is not a CA. For `regenerate`, it is the type of the new key chain and must equal `keySource.keyChainType` if both are set. For the other key sources, it must match the key chain they describe.",
            "type": "string",
            "enum": [
              "standalone",
              "internalChain"
            ]
          },
          "keySource": {
            "oneOf": [
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "private-jwk"
                  },
                  "jwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string",
                        "description": "Key type (for example EC)."
                      },
                      "x": {
                        "type": "string",
                        "description": "Elliptic curve public x coordinate."
                      },
                      "y": {
                        "type": "string",
                        "description": "Elliptic curve public y coordinate."
                      },
                      "crv": {
                        "type": "string",
                        "description": "Elliptic curve name."
                      },
                      "d": {
                        "type": "string",
                        "description": "Private key value."
                      },
                      "alg": {
                        "description": "Optional algorithm hint.",
                        "type": "string"
                      },
                      "kid": {
                        "description": "Optional key identifier.",
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv",
                      "d"
                    ],
                    "additionalProperties": false
                  },
                  "activeJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string",
                        "description": "Key type (for example EC)."
                      },
                      "x": {
                        "type": "string",
                        "description": "Elliptic curve public x coordinate."
                      },
                      "y": {
                        "type": "string",
                        "description": "Elliptic curve public y coordinate."
                      },
                      "crv": {
                        "type": "string",
                        "description": "Elliptic curve name."
                      },
                      "d": {
                        "type": "string",
                        "description": "Private key value."
                      },
                      "alg": {
                        "description": "Optional algorithm hint.",
                        "type": "string"
                      },
                      "kid": {
                        "description": "Optional key identifier.",
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv",
                      "d"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "type",
                  "jwk"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "external-reference"
                  },
                  "provider": {
                    "type": "string"
                  },
                  "externalKeyId": {
                    "type": "string"
                  },
                  "publicJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string"
                      },
                      "x": {
                        "type": "string"
                      },
                      "y": {
                        "type": "string"
                      },
                      "crv": {
                        "type": "string"
                      },
                      "alg": {
                        "type": "string"
                      },
                      "kid": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv"
                    ],
                    "additionalProperties": false
                  },
                  "activeExternalKeyId": {
                    "type": "string"
                  },
                  "activePublicJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string"
                      },
                      "x": {
                        "type": "string"
                      },
                      "y": {
                        "type": "string"
                      },
                      "crv": {
                        "type": "string"
                      },
                      "alg": {
                        "type": "string"
                      },
                      "kid": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "type",
                  "provider",
                  "externalKeyId",
                  "publicJwk"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "required"
                  },
                  "publicJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string"
                      },
                      "x": {
                        "type": "string"
                      },
                      "y": {
                        "type": "string"
                      },
                      "crv": {
                        "type": "string"
                      },
                      "alg": {
                        "type": "string"
                      },
                      "kid": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "type"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "regenerate"
                  },
                  "keyChainType": {
                    "type": "string",
                    "enum": [
                      "standalone",
                      "internalChain"
                    ]
                  }
                },
                "required": [
                  "type"
                ],
                "additionalProperties": false
              }
            ]
          },
          "crt": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "activeCertificate": {
            "description": "Active certificate for an internal key chain.",
            "type": "string"
          },
          "kmsProvider": {
            "type": "string"
          },
          "rotationPolicy": {
            "type": "object",
            "properties": {
              "enabled": {
                "type": "boolean"
              },
              "intervalDays": {
                "anyOf": [
                  {
                    "type": "number",
                    "minimum": 1,
                    "maximum": 3650
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "certValidityDays": {
                "anyOf": [
                  {
                    "type": "number",
                    "minimum": 1,
                    "maximum": 3650
                  },
                  {
                    "type": "null"
                  }
                ]
              }
            },
            "required": [
              "enabled"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "usageType",
          "keySource"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "$schema",
      "metadata",
      "spec"
    ],
    "additionalProperties": false
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v3/PresentationConfigFile.schema.json",
    "title": "PresentationConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v3/PresentationConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/PresentationConfigCreateDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "PresentationConfigCreateDto": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Presentation configuration identifier."
          },
          "description": {
            "description": "Optional presentation configuration description.",
            "type": [
              "string",
              "null"
            ]
          },
          "lifeTime": {
            "description": "Presentation request lifetime in seconds.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "skewSeconds": {
            "description": "Clock skew tolerance in seconds.",
            "type": "integer",
            "minimum": 0,
            "maximum": 9007199254740991
          },
          "statusCheckMode": {
            "description": "Revocation/status check mode.",
            "type": "string",
            "enum": [
              "strict",
              "best_effort",
              "disabled"
            ]
          },
          "dcql_query": {
            "type": "object",
            "properties": {
              "credentials": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "oneOf": [
                    {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "minLength": 1,
                          "pattern": "^[A-Za-z0-9_-]+$",
                          "description": "Credential query identifier."
                        },
                        "multiple": {
                          "description": "Allow multiple matching credentials.",
                          "type": "boolean"
                        },
                        "claim_sets": {
                          "description": "Optional claim set constraints.",
                          "type": "array",
                          "items": {
                            "type": "array",
                            "items": {
                              "type": "string"
                            }
                          }
                        },
                        "trusted_authorities": {
                          "description": "Optional trusted authority constraints.",
                          "type": "array",
                          "items": {
                            "oneOf": [
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "etsi_tl",
                                    "description": "Trusted authority type discriminator for ETSI trust lists."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "object",
                                      "properties": {
                                        "trustListId": {
                                          "description": "Optional trust list id reference.",
                                          "type": "string"
                                        },
                                        "url": {
                                          "description": "Optional trust list URL reference.",
                                          "anyOf": [
                                            {
                                              "type": "string",
                                              "format": "uri"
                                            },
                                            {
                                              "type": "string",
                                              "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                            }
                                          ]
                                        },
                                        "verifierKey": {
                                          "description": "Optional verifier key material.",
                                          "type": "object",
                                          "propertyNames": {
                                            "type": "string"
                                          },
                                          "additionalProperties": {}
                                        },
                                        "verifierX509Der": {
                                          "description": "Optional verifier certificate in DER/base64 form.",
                                          "type": "string"
                                        }
                                      },
                                      "additionalProperties": false
                                    },
                                    "description": "Trust list references for ETSI TL verification."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "openid_federation",
                                    "description": "Trusted authority type discriminator for OpenID Federation."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "string"
                                    },
                                    "description": "OpenID Federation authority identifiers."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              }
                            ]
                          }
                        },
                        "format": {
                          "type": "string",
                          "const": "dc+sd-jwt",
                          "description": "Credential format discriminator."
                        },
                        "meta": {
                          "type": "object",
                          "properties": {
                            "vct_values": {
                              "minItems": 1,
                              "type": "array",
                              "items": {
                                "type": "string"
                              },
                              "description": "Accepted VCT values."
                            }
                          },
                          "required": [
                            "vct_values"
                          ],
                          "additionalProperties": false
                        },
                        "claims": {
                          "description": "Optional claim-level constraints.",
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "id": {
                                "description": "Optional claim query id.",
                                "type": "string"
                              },
                              "path": {
                                "type": "array",
                                "items": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "description": "Path to the claim value in presented credentials."
                              },
                              "values": {
                                "description": "Optional allowed values for the claim. A disclosed value must equal one of them in type and value.",
                                "minItems": 1,
                                "type": "array",
                                "items": {
                                  "anyOf": [
                                    {
                                      "type": "string"
                                    },
                                    {
                                      "type": "integer",
                                      "minimum": -9007199254740991,
                                      "maximum": 9007199254740991
                                    },
                                    {
                                      "type": "boolean"
                                    }
                                  ]
                                }
                              }
                            },
                            "required": [
                              "path"
                            ],
                            "additionalProperties": false
                          }
                        }
                      },
                      "required": [
                        "id",
                        "format",
                        "meta"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "minLength": 1,
                          "pattern": "^[A-Za-z0-9_-]+$",
                          "description": "Credential query identifier."
                        },
                        "multiple": {
                          "description": "Allow multiple matching credentials.",
                          "type": "boolean"
                        },
                        "claim_sets": {
                          "description": "Optional claim set constraints.",
                          "type": "array",
                          "items": {
                            "type": "array",
                            "items": {
                              "type": "string"
                            }
                          }
                        },
                        "trusted_authorities": {
                          "description": "Optional trusted authority constraints.",
                          "type": "array",
                          "items": {
                            "oneOf": [
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "etsi_tl",
                                    "description": "Trusted authority type discriminator for ETSI trust lists."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "object",
                                      "properties": {
                                        "trustListId": {
                                          "description": "Optional trust list id reference.",
                                          "type": "string"
                                        },
                                        "url": {
                                          "description": "Optional trust list URL reference.",
                                          "anyOf": [
                                            {
                                              "type": "string",
                                              "format": "uri"
                                            },
                                            {
                                              "type": "string",
                                              "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                            }
                                          ]
                                        },
                                        "verifierKey": {
                                          "description": "Optional verifier key material.",
                                          "type": "object",
                                          "propertyNames": {
                                            "type": "string"
                                          },
                                          "additionalProperties": {}
                                        },
                                        "verifierX509Der": {
                                          "description": "Optional verifier certificate in DER/base64 form.",
                                          "type": "string"
                                        }
                                      },
                                      "additionalProperties": false
                                    },
                                    "description": "Trust list references for ETSI TL verification."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "openid_federation",
                                    "description": "Trusted authority type discriminator for OpenID Federation."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "string"
                                    },
                                    "description": "OpenID Federation authority identifiers."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              }
                            ]
                          }
                        },
                        "format": {
                          "type": "string",
                          "const": "mso_mdoc",
                          "description": "Credential format discriminator."
                        },
                        "meta": {
                          "type": "object",
                          "properties": {
                            "doctype_value": {
                              "type": "string",
                              "minLength": 1,
                              "description": "Expected mDoc doctype value."
                            }
                          },
                          "required": [
                            "doctype_value"
                          ],
                          "additionalProperties": false
                        },
                        "claims": {
                          "description": "Optional mDoc claim-level constraints.",
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "id": {
                                "description": "Optional claim query id.",
                                "type": "string"
                              },
                              "path": {
                                "type": "array",
                                "items": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "description": "Path to the claim value in presented credentials."
                              },
                              "values": {
                                "description": "Optional allowed values for the claim. A disclosed value must equal one of them in type and value.",
                                "minItems": 1,
                                "type": "array",
                                "items": {
                                  "anyOf": [
                                    {
                                      "type": "string"
                                    },
                                    {
                                      "type": "integer",
                                      "minimum": -9007199254740991,
                                      "maximum": 9007199254740991
                                    },
                                    {
                                      "type": "boolean"
                                    }
                                  ]
                                }
                              },
                              "intent_to_retain": {
                                "description": "Whether relying party intends to retain the claim.",
                                "type": "boolean"
                              }
                            },
                            "required": [
                              "path"
                            ],
                            "additionalProperties": false
                          }
                        }
                      },
                      "required": [
                        "id",
                        "format",
                        "meta"
                      ],
                      "additionalProperties": false
                    }
                  ]
                },
                "description": "Credential queries requested by the verifier."
              },
              "credential_sets": {
                "description": "Optional higher-level credential set requirements.",
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "options": {
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "minItems": 1,
                        "type": "array",
                        "items": {
                          "type": "string"
                        }
                      },
                      "description": "Alternative credential query id combinations."
                    },
                    "required": {
                      "description": "Whether this credential set is mandatory.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "options"
                  ],
                  "additionalProperties": false
                }
              }
            },
            "required": [
              "credentials"
            ],
            "additionalProperties": false,
            "description": "DCQL query defining requested credentials and claims."
          },
          "transaction_data": {
            "description": "Optional transaction data descriptors.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "description": "Transaction data type identifier."
                    },
                    "credential_ids": {
                      "type": "array",
                      "items": {
                        "type": "string"
                      },
                      "description": "Credential query ids this transaction data applies to."
                    },
                    "payload": {
                      "description": "Transaction details. Required for TS12 SCA transaction data."
                    }
                  },
                  "required": [
                    "type",
                    "credential_ids"
                  ],
                  "additionalProperties": {}
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "registration_cert": {
            "description": "Optional registration certificate request settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string"
                  },
                  "body": {
                    "type": "object",
                    "properties": {
                      "privacy_policy": {
                        "type": "string"
                      },
                      "support_uri": {
                        "type": "string"
                      },
                      "intermediary": {
                        "type": "string"
                      },
                      "purpose": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "properties": {
                            "lang": {
                              "type": "string"
                            },
                            "content": {
                              "type": "string"
                            }
                          },
                          "required": [
                            "lang",
                            "content"
                          ],
                          "additionalProperties": false
                        }
                      },
                      "credentials": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "propertyNames": {
                            "type": "string"
                          },
                          "additionalProperties": {}
                        }
                      },
                      "provides_attestations": {
                        "type": "array",
                        "items": {
                          "type": "string",
                          "minLength": 1
                        }
                      }
                    },
                    "additionalProperties": false
                  },
                  "jwt": {
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "registrationCertImportJwt": {
            "description": "Optional imported registration certificate JWT.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertImportId": {
            "description": "Optional registrar-side registration certificate id.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodyPrivacyPolicy": {
            "description": "Optional registration certificate privacy policy URI.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodySupportUri": {
            "description": "Optional registration certificate support URI.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodyIntermediary": {
            "description": "Optional registration certificate intermediary.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodyPurpose": {
            "description": "Optional registration certificate purpose entries.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "lang": {
                      "type": "string"
                    },
                    "content": {
                      "type": "string"
                    }
                  },
                  "additionalProperties": false
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "webhookEndpointId": {
            "description": "Optional webhook endpoint id for presentation callbacks.",
            "type": [
              "string",
              "null"
            ]
          },
          "attached": {
            "description": "Optional attachments included with presentation requests.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "format": {
                      "type": "string",
                      "description": "Attachment format identifier."
                    },
                    "data": {
                      "description": "Attachment payload."
                    },
                    "credential_ids": {
                      "description": "Optional credential query ids bound to this attachment.",
                      "type": "array",
                      "items": {
                        "type": "string"
                      }
                    }
                  },
                  "required": [
                    "format",
                    "data"
                  ],
                  "additionalProperties": false
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "redirectUri": {
            "description": "Optional redirect URI after presentation completion.",
            "type": [
              "string",
              "null"
            ]
          },
          "accessKeyChainId": {
            "description": "Optional key chain id for access token/auth operations.",
            "type": [
              "string",
              "null"
            ]
          },
          "readerAuth": {
            "description": "Whether reader authentication is required for mDoc requests.",
            "type": [
              "boolean",
              "null"
            ]
          }
        },
        "required": [
          "id",
          "dcql_query"
        ],
        "additionalProperties": false,
        "title": "PresentationConfigCreateDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v3/TenantConfigFile.schema.json",
    "title": "TenantConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v3/TenantConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ]
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "type": "object",
        "properties": {
          "name": {
            "default": "EUDIPLO",
            "description": "Display name of the tenant.",
            "type": "string",
            "minLength": 1
          },
          "description": {
            "description": "Optional tenant description.",
            "type": "string",
            "minLength": 1
          },
          "sessionConfig": {
            "description": "Optional tenant-specific session storage configuration.",
            "type": "object",
            "properties": {
              "ttlSeconds": {
                "description": "Session time-to-live in seconds.",
                "type": "integer",
                "minimum": 60,
                "maximum": 9007199254740991
              },
              "cleanupMode": {
                "description": "Whether to fully delete or anonymize expired sessions.",
                "type": "string",
                "enum": [
                  "full",
                  "anonymize"
                ]
              }
            },
            "additionalProperties": false
          },
          "statusListConfig": {
            "description": "Optional tenant-specific status list defaults.",
            "type": "object",
            "properties": {
              "capacity": {
                "description": "Default status list capacity.",
                "type": "integer",
                "minimum": 100,
                "maximum": 9007199254740991
              },
              "bits": {
                "description": "Bits-per-status setting (1, 2, 4, or 8).",
                "anyOf": [
                  {
                    "type": "number",
                    "const": 1
                  },
                  {
                    "type": "number",
                    "const": 2
                  },
                  {
                    "type": "number",
                    "const": 4
                  },
                  {
                    "type": "number",
                    "const": 8
                  }
                ]
              },
              "ttl": {
                "description": "JWT TTL for status list tokens in seconds.",
                "type": "integer",
                "minimum": 60,
                "maximum": 9007199254740991
              },
              "immediateUpdate": {
                "description": "Regenerate status list JWTs immediately after status updates.",
                "type": "boolean"
              },
              "enableAggregation": {
                "description": "Include aggregation_uri in generated status list JWTs.",
                "type": "boolean"
              }
            },
            "additionalProperties": false
          },
          "defaultKeyChains": {
            "type": "object",
            "properties": {
              "access": {
                "description": "ID of the access key chain used where no configuration names one: presentation requests of configurations without accessKeyChainId and the signed issuer metadata. Without it, EUDIPLO picks one of the tenant's access key chains by rule.",
                "type": "string",
                "minLength": 1
              }
            },
            "additionalProperties": false,
            "description": "The tenant's key chain per usage type, used where no configuration names one. A usage type without an entry uses a key chain picked by rule."
          }
        },
        "required": [
          "name"
        ],
        "additionalProperties": false,
        "description": "Payload used when importing tenant metadata from config files."
      }
    },
    "required": [
      "$schema",
      "metadata",
      "spec"
    ],
    "additionalProperties": false
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v3/TrustListConfigFile.schema.json",
    "title": "TrustListConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v3/TrustListConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/TrustListCreateDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "TrustListCreateDto": {
        "type": "object",
        "properties": {
          "id": {
            "description": "Optional trust list id. If omitted, one may be generated.",
            "type": "string",
            "minLength": 1
          },
          "description": {
            "description": "Optional trust list description.",
            "type": "string"
          },
          "profile": {
            "description": "Profile of the list, which decides the identifiers it publishes: \"eaa-providers\" (default) for providers of electronic attestations of attributes, with EUDIPLO-defined identifiers that `identifiers` can replace; \"pid-providers\" for PID providers (ETSI TS 119 602 Annex D); \"wallet-providers\" for wallet providers (Annex E). Every entity of the list is published under this profile.",
            "type": "string",
            "enum": [
              "eaa-providers",
              "pid-providers",
              "wallet-providers"
            ]
          },
          "scheme": {
            "type": "object",
            "properties": {
              "name": {
                "type": "string",
                "minLength": 1,
                "maxLength": 512,
                "description": "Name of the scheme, unique among the schemes of the operator, without a territory prefix: the list publishes it in English as \"EU:<name>\" (ETSI TS 119 602 clause 6.3.6)."
              },
              "operatorName": {
                "description": "Optional name of the scheme operator (SchemeOperatorName, clause 6.3.4). Defaults to the tenant name.",
                "type": "string",
                "minLength": 1,
                "maxLength": 512
              },
              "operatorAddress": {
                "type": "object",
                "properties": {
                  "streetAddress": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 512,
                    "description": "Street address of the scheme operator (clause 6.3.5.1)."
                  },
                  "locality": {
                    "description": "Optional locality or city.",
                    "type": "string",
                    "maxLength": 512
                  },
                  "postalCode": {
                    "description": "Optional postal code.",
                    "type": "string",
                    "maxLength": 512
                  },
                  "country": {
                    "type": "string",
                    "enum": [
                      "AD",
                      "AE",
                      "AF",
                      "AG",
                      "AI",
                      "AL",
                      "AM",
                      "AO",
                      "AQ",
                      "AR",
                      "AS",
                      "AT",
                      "AU",
                      "AW",
                      "AX",
                      "AZ",
                      "BA",
                      "BB",
                      "BD",
                      "BE",
                      "BF",
                      "BG",
                      "BH",
                      "BI",
                      "BJ",
                      "BL",
                      "BM",
                      "BN",
                      "BO",
                      "BQ",
                      "BR",
                      "BS",
                      "BT",
                      "BV",
                      "BW",
                      "BY",
                      "BZ",
                      "CA",
                      "CC",
                      "CD",
                      "CF",
                      "CG",
                      "CH",
                      "CI",
                      "CK",
                      "CL",
                      "CM",
                      "CN",
                      "CO",
                      "CR",
                      "CU",
                      "CV",
                      "CW",
                      "CX",
                      "CY",
                      "CZ",
                      "DE",
                      "DJ",
                      "DK",
                      "DM",
                      "DO",
                      "DZ",
                      "EC",
                      "EE",
                      "EG",
                      "EH",
                      "EL",
                      "ER",
                      "ES",
                      "ET",
                      "EU",
                      "FI",
                      "FJ",
                      "FK",
                      "FM",
                      "FO",
                      "FR",
                      "GA",
                      "GD",
                      "GE",
                      "GF",
                      "GG",
                      "GH",
                      "GI",
                      "GL",
                      "GM",
                      "GN",
                      "GP",
                      "GQ",
                      "GS",
                      "GT",
                      "GU",
                      "GW",
                      "GY",
                      "HK",
                      "HM",
                      "HN",
                      "HR",
                      "HT",
                      "HU",
                      "ID",
                      "IE",
                      "IL",
                      "IM",
                      "IN",
                      "IO",
                      "IQ",
                      "IR",
                      "IS",
                      "IT",
                      "JE",
                      "JM",
                      "JO",
                      "JP",
                      "KE",
                      "KG",
                      "KH",
                      "KI",
                      "KM",
                      "KN",
                      "KP",
                      "KR",
                      "KW",
                      "KY",
                      "KZ",
                      "LA",
                      "LB",
                      "LC",
                      "LI",
                      "LK",
                      "LR",
                      "LS",
                      "LT",
                      "LU",
                      "LV",
                      "LY",
                      "MA",
                      "MC",
                      "MD",
                      "ME",
                      "MF",
                      "MG",
                      "MH",
                      "MK",
                      "ML",
                      "MM",
                      "MN",
                      "MO",
                      "MP",
                      "MQ",
                      "MR",
                      "MS",
                      "MT",
                      "MU",
                      "MV",
                      "MW",
                      "MX",
                      "MY",
                      "MZ",
                      "NA",
                      "NC",
                      "NE",
                      "NF",
                      "NG",
                      "NI",
                      "NL",
                      "NO",
                      "NP",
                      "NR",
                      "NU",
                      "NZ",
                      "OM",
                      "PA",
                      "PE",
                      "PF",
                      "PG",
                      "PH",
                      "PK",
                      "PL",
                      "PM",
                      "PN",
                      "PR",
                      "PS",
                      "PT",
                      "PW",
                      "PY",
                      "QA",
                      "RE",
                      "RO",
                      "RS",
                      "RU",
                      "RW",
                      "SA",
                      "SB",
                      "SC",
                      "SD",
                      "SE",
                      "SG",
                      "SH",
                      "SI",
                      "SJ",
                      "SK",
                      "SL",
                      "SM",
                      "SN",
                      "SO",
                      "SR",
                      "SS",
                      "ST",
                      "SV",
                      "SX",
                      "SY",
                      "SZ",
                      "TC",
                      "TD",
                      "TF",
                      "TG",
                      "TH",
                      "TJ",
                      "TK",
                      "TL",
                      "TM",
                      "TN",
                      "TO",
                      "TR",
                      "TT",
                      "TV",
                      "TW",
                      "TZ",
                      "UA",
                      "UG",
                      "UK",
                      "UM",
                      "US",
                      "UY",
                      "UZ",
                      "VA",
                      "VC",
                      "VE",
                      "VG",
                      "VI",
                      "VN",
                      "VU",
                      "WF",
                      "WS",
                      "YE",
                      "YT",
                      "ZA",
                      "ZM",
                      "ZW"
                    ],
                    "description": "Country of the scheme operator: an ISO 3166-1 alpha-2 code in capital letters, with \"UK\" for the United Kingdom, \"EL\" for Greece and \"EU\" for the European Union (ETSI TS 119 602 clause 6.1.5)."
                  },
                  "contactUri": {
                    "type": "string",
                    "pattern": "^(?:mailto:)?[A-Za-z0-9!$'*+_~-]+(?:\\.[A-Za-z0-9!$'*+_~-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$",
                    "description": "E-mail address of the help line of the scheme operator, published as a mailto: URI (ETSI TS 119 602 clause 6.3.5.2)."
                  },
                  "website": {
                    "type": "string",
                    "pattern": "^https?:\\/\\/[^\\s/?#]+(?:[/?#]\\S*)?$",
                    "description": "Web site of the scheme operator, an absolute http or https URI (ETSI TS 119 602 clause 6.3.5.2)."
                  },
                  "phone": {
                    "description": "Optional telephone number of the help line in international form, published as a tel: URI (ETSI TS 119 602 clause 6.3.5.2).",
                    "type": "string",
                    "pattern": "^(?:tel:)?\\+(?:[0-9][().-]?){2,14}[0-9]$"
                  }
                },
                "required": [
                  "streetAddress",
                  "country",
                  "contactUri",
                  "website"
                ],
                "additionalProperties": false
              },
              "informationUri": {
                "type": "string",
                "format": "uri",
                "description": "URI of a page where relying parties find information about the scheme and the list: its scope, the approval process and criteria, and contacts (SchemeInformationURI, clause 6.3.7; Tables D.1 and E.1 a)."
              },
              "previousVersionsUri": {
                "type": "string",
                "format": "uri",
                "description": "Optional URI where relying parties retrieve all previous instances of the list, published as a second SchemeInformationURI (Tables D.1 and E.1 b). A \"pid-providers\" or \"wallet-providers\" list without one publishes the public endpoint that serves its previous versions, <PUBLIC_URL>/issuers/<tenant>/trust-list/<id>/versions."
              },
              "policyUri": {
                "type": "string",
                "format": "uri",
                "description": "URI of the policy under which the scheme operator operates, published as LoTEPolicy (PolicyOrLegalNotice, clause 6.3.11). Set either policyUri or legalNotice."
              },
              "legalNotice": {
                "description": "Text of the legal notice of the scheme, published in English as LoTELegalNotice (PolicyOrLegalNotice, clause 6.3.11). Set either policyUri or legalNotice.",
                "type": "string",
                "minLength": 1,
                "maxLength": 8192
              }
            },
            "required": [
              "name",
              "operatorAddress",
              "informationUri"
            ],
            "additionalProperties": false
          },
          "identifiers": {
            "type": "object",
            "properties": {
              "loteType": {
                "type": "string",
                "format": "uri",
                "description": "Optional LoTEType (clause 6.3.3). Defaults to http://uri.etsi.org/19602/LoTEType/EUEAAProvidersList, which EUDIPLO defines."
              },
              "statusDeterminationApproach": {
                "type": "string",
                "format": "uri",
                "description": "Optional StatusDeterminationApproach (clause 6.3.8). Defaults to http://uri.etsi.org/19602/EUEAAProvidersList/StatusDetn/EU, which EUDIPLO defines."
              },
              "schemeTypeCommunityRules": {
                "type": "string",
                "format": "uri",
                "description": "Optional SchemeTypeCommunityRules (clause 6.3.9): a URI that identifies the policy or rules the providers are approved against. Defaults to http://uri.etsi.org/19602/EUEAAProviders/schemerules/EU, which EUDIPLO defines."
              },
              "issuanceServiceType": {
                "type": "string",
                "format": "uri",
                "description": "Optional ServiceTypeIdentifier of the issuer certificates (clause 6.6.1). Defaults to http://uri.etsi.org/19602/SvcType/EAA/Issuance, which EUDIPLO defines."
              },
              "revocationServiceType": {
                "type": "string",
                "format": "uri",
                "description": "Optional ServiceTypeIdentifier of the revocation certificates (clause 6.6.1). Defaults to http://uri.etsi.org/19602/SvcType/EAA/Revocation, which EUDIPLO defines."
              }
            },
            "additionalProperties": false
          },
          "keyChainId": {
            "description": "Optional key chain id used to sign trust list payloads.",
            "type": "string",
            "minLength": 1
          },
          "entities": {
            "minItems": 1,
            "type": "array",
            "items": {
              "oneOf": [
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "internal",
                      "description": "`internal` references key chains of this tenant; `external` carries the certificates directly, as PEM or Base64 DER."
                    },
                    "issuerKeyChainId": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Key chain id for issuer certificate material."
                    },
                    "revocationKeyChainId": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Key chain id for revocation/status list certificate material."
                    },
                    "info": {
                      "type": "object",
                      "properties": {
                        "name": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Display name of the trusted entity."
                        },
                        "lang": {
                          "description": "Optional language of the entity's name, postal address, contact and information URI: an IETF RFC 5646 language tag in lower case, for example en or de-at (ETSI TS 119 602 clause 6.1.4). Defaults to en. With another language, the list publishes these texts in that language and again under en with the same text, since every list supports English (clause 6.1.4); service names are published in English only.",
                          "type": "string",
                          "pattern": "^(?:(?:[a-z]{2,3}(?:-[a-z]{3}){0,3}|[a-z]{4,8})(?:-[a-z]{4})?(?:-(?:[a-z]{2}|[0-9]{3}))?(?:-(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3}))*(?:-[0-9a-wy-z](?:-[a-z0-9]{2,8})+)*(?:-x(?:-[a-z0-9]{1,8})+)?)$"
                        },
                        "locale": {
                          "description": "Optional locale identifier.",
                          "type": "string"
                        },
                        "uri": {
                          "description": "Optional absolute URI where relying parties find information about the entity, published as TEInformationURI. Required on \"pid-providers\" and \"wallet-providers\" lists, where it is the web page with the policies, terms and conditions of the provider (Tables D.2 and E.2). Write it as a URL parser serializes it, for example https://example.com/about with spaces percent-encoded.",
                          "type": "string",
                          "format": "uri"
                        },
                        "country": {
                          "description": "Optional country of the postal address: an ISO 3166-1 alpha-2 code in capital letters, with \"UK\" for the United Kingdom, \"EL\" for Greece and \"EU\" for the European Union (ETSI TS 119 602 clause 6.1.5). Defaults to EU. Required on \"pid-providers\" and \"wallet-providers\" lists (Tables D.2 and E.2 a), which name the responsible EU Member State in memberState.",
                          "type": "string",
                          "enum": [
                            "AD",
                            "AE",
                            "AF",
                            "AG",
                            "AI",
                            "AL",
                            "AM",
                            "AO",
                            "AQ",
                            "AR",
                            "AS",
                            "AT",
                            "AU",
                            "AW",
                            "AX",
                            "AZ",
                            "BA",
                            "BB",
                            "BD",
                            "BE",
                            "BF",
                            "BG",
                            "BH",
                            "BI",
                            "BJ",
                            "BL",
                            "BM",
                            "BN",
                            "BO",
                            "BQ",
                            "BR",
                            "BS",
                            "BT",
                            "BV",
                            "BW",
                            "BY",
                            "BZ",
                            "CA",
                            "CC",
                            "CD",
                            "CF",
                            "CG",
                            "CH",
                            "CI",
                            "CK",
                            "CL",
                            "CM",
                            "CN",
                            "CO",
                            "CR",
                            "CU",
                            "CV",
                            "CW",
                            "CX",
                            "CY",
                            "CZ",
                            "DE",
                            "DJ",
                            "DK",
                            "DM",
                            "DO",
                            "DZ",
                            "EC",
                            "EE",
                            "EG",
                            "EH",
                            "EL",
                            "ER",
                            "ES",
                            "ET",
                            "EU",
                            "FI",
                            "FJ",
                            "FK",
                            "FM",
                            "FO",
                            "FR",
                            "GA",
                            "GD",
                            "GE",
                            "GF",
                            "GG",
                            "GH",
                            "GI",
                            "GL",
                            "GM",
                            "GN",
                            "GP",
                            "GQ",
                            "GS",
                            "GT",
                            "GU",
                            "GW",
                            "GY",
                            "HK",
                            "HM",
                            "HN",
                            "HR",
                            "HT",
                            "HU",
                            "ID",
                            "IE",
                            "IL",
                            "IM",
                            "IN",
                            "IO",
                            "IQ",
                            "IR",
                            "IS",
                            "IT",
                            "JE",
                            "JM",
                            "JO",
                            "JP",
                            "KE",
                            "KG",
                            "KH",
                            "KI",
                            "KM",
                            "KN",
                            "KP",
                            "KR",
                            "KW",
                            "KY",
                            "KZ",
                            "LA",
                            "LB",
                            "LC",
                            "LI",
                            "LK",
                            "LR",
                            "LS",
                            "LT",
                            "LU",
                            "LV",
                            "LY",
                            "MA",
                            "MC",
                            "MD",
                            "ME",
                            "MF",
                            "MG",
                            "MH",
                            "MK",
                            "ML",
                            "MM",
                            "MN",
                            "MO",
                            "MP",
                            "MQ",
                            "MR",
                            "MS",
                            "MT",
                            "MU",
                            "MV",
                            "MW",
                            "MX",
                            "MY",
                            "MZ",
                            "NA",
                            "NC",
                            "NE",
                            "NF",
                            "NG",
                            "NI",
                            "NL",
                            "NO",
                            "NP",
                            "NR",
                            "NU",
                            "NZ",
                            "OM",
                            "PA",
                            "PE",
                            "PF",
                            "PG",
                            "PH",
                            "PK",
                            "PL",
                            "PM",
                            "PN",
                            "PR",
                            "PS",
                            "PT",
                            "PW",
                            "PY",
                            "QA",
                            "RE",
                            "RO",
                            "RS",
                            "RU",
                            "RW",
                            "SA",
                            "SB",
                            "SC",
                            "SD",
                            "SE",
                            "SG",
                            "SH",
                            "SI",
                            "SJ",
                            "SK",
                            "SL",
                            "SM",
                            "SN",
                            "SO",
                            "SR",
                            "SS",
                            "ST",
                            "SV",
                            "SX",
                            "SY",
                            "SZ",
                            "TC",
                            "TD",
                            "TF",
                            "TG",
                            "TH",
                            "TJ",
                            "TK",
                            "TL",
                            "TM",
                            "TN",
                            "TO",
                            "TR",
                            "TT",
                            "TV",
                            "TW",
                            "TZ",
                            "UA",
                            "UG",
                            "UK",
                            "UM",
                            "US",
                            "UY",
                            "UZ",
                            "VA",
                            "VC",
                            "VE",
                            "VG",
                            "VI",
                            "VN",
                            "VU",
                            "WF",
                            "WS",
                            "YE",
                            "YT",
                            "ZA",
                            "ZM",
                            "ZW"
                          ]
                        },
                        "locality": {
                          "description": "Optional locality or city.",
                          "type": "string"
                        },
                        "postalCode": {
                          "description": "Optional postal code.",
                          "type": "string"
                        },
                        "streetAddress": {
                          "description": "Optional street address. Required on \"pid-providers\" and \"wallet-providers\" lists (Tables D.2 and E.2 a).",
                          "type": "string"
                        },
                        "tradeName": {
                          "description": "Optional official registration identifier of the entity, for example its organizationIdentifier such as VATDE-123456789, published as TETradeName (ETSI TS 119 602 clause 6.5.2; Tables D.2 and E.2 require it where such an identifier exists).",
                          "type": "string",
                          "minLength": 1,
                          "maxLength": 512
                        },
                        "memberState": {
                          "description": "The EU Member State responsible for the provider, as ISO 3166-1 alpha-2 code (GR for Greece), published in TEInformationURI as http://uri.etsi.org/19602/ListOfTrustedEntities/PIDProvider/<code> or .../WalletProvider/<code> (ETSI TS 119 602 Tables D.2 and E.2 c). Required on \"pid-providers\" and \"wallet-providers\" lists and refused on others.",
                          "type": "string",
                          "enum": [
                            "AT",
                            "BE",
                            "BG",
                            "CY",
                            "CZ",
                            "DE",
                            "DK",
                            "EE",
                            "ES",
                            "FI",
                            "FR",
                            "GR",
                            "HR",
                            "HU",
                            "IE",
                            "IT",
                            "LT",
                            "LU",
                            "LV",
                            "MT",
                            "NL",
                            "PL",
                            "PT",
                            "RO",
                            "SE",
                            "SI",
                            "SK"
                          ]
                        },
                        "contactUri": {
                          "type": "string",
                          "pattern": "^(?:mailto:)?[A-Za-z0-9!$'*+_~-]+(?:\\.[A-Za-z0-9!$'*+_~-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$",
                          "description": "E-mail address of the entity, for example info@example.com or mailto:info@example.com, published as a mailto: URI in TEElectronicAddress (ETSI TS 119 602 clause 6.5.3.2). Use ASCII characters; write an internationalized domain in its xn-- form."
                        },
                        "website": {
                          "type": "string",
                          "pattern": "^https?:\\/\\/[^\\s/?#]+(?:[/?#]\\S*)?$",
                          "description": "Web site of the entity, an absolute http or https URI published in TEElectronicAddress (ETSI TS 119 602 clause 6.5.3.2). Write it as a URL parser serializes it, for example https://example.com/."
                        },
                        "phone": {
                          "description": "Optional telephone number of the entity in international form, for example +49-30-1234567 or tel:+49-30-1234567, published as a tel: URI in TEElectronicAddress (ETSI TS 119 602 clause 6.5.3.2). Required on \"pid-providers\" and \"wallet-providers\" lists (Tables D.2 and E.2).",
                          "type": "string",
                          "pattern": "^(?:tel:)?\\+(?:[0-9][().-]?){2,14}[0-9]$"
                        }
                      },
                      "required": [
                        "name",
                        "contactUri",
                        "website"
                      ],
                      "additionalProperties": false,
                      "description": "Entity metadata."
                    },
                    "walletSolution": {
                      "type": "object",
                      "properties": {
                        "name": {
                          "type": "string",
                          "minLength": 1,
                          "maxLength": 512,
                          "description": "Name of the wallet solution, published as ServiceName of both services of the entity (ETSI TS 119 602 Table E.3)."
                        },
                        "uniqueIdentifier": {
                          "type": "string",
                          "format": "uri",
                          "description": "Reference number of the wallet solution as an absolute URI, for example a URN, published in the ServiceUniqueIdentifier extension of both services (ETSI TS 119 602 clause 6.6.9.1 and Table E.3)."
                        }
                      },
                      "required": [
                        "name",
                        "uniqueIdentifier"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "required": [
                    "type",
                    "issuerKeyChainId",
                    "revocationKeyChainId",
                    "info"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "external",
                      "description": "`internal` references key chains of this tenant; `external` carries the certificates directly, as PEM or Base64 DER."
                    },
                    "issuerCertPem": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Issuer certificate as PEM or Base64 DER."
                    },
                    "revocationCertPem": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Revocation/status certificate as PEM or Base64 DER."
                    },
                    "info": {
                      "type": "object",
                      "properties": {
                        "name": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Display name of the trusted entity."
                        },
                        "lang": {
                          "description": "Optional language of the entity's name, postal address, contact and information URI: an IETF RFC 5646 language tag in lower case, for example en or de-at (ETSI TS 119 602 clause 6.1.4). Defaults to en. With another language, the list publishes these texts in that language and again under en with the same text, since every list supports English (clause 6.1.4); service names are published in English only.",
                          "type": "string",
                          "pattern": "^(?:(?:[a-z]{2,3}(?:-[a-z]{3}){0,3}|[a-z]{4,8})(?:-[a-z]{4})?(?:-(?:[a-z]{2}|[0-9]{3}))?(?:-(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3}))*(?:-[0-9a-wy-z](?:-[a-z0-9]{2,8})+)*(?:-x(?:-[a-z0-9]{1,8})+)?)$"
                        },
                        "locale": {
                          "description": "Optional locale identifier.",
                          "type": "string"
                        },
                        "uri": {
                          "description": "Optional absolute URI where relying parties find information about the entity, published as TEInformationURI. Required on \"pid-providers\" and \"wallet-providers\" lists, where it is the web page with the policies, terms and conditions of the provider (Tables D.2 and E.2). Write it as a URL parser serializes it, for example https://example.com/about with spaces percent-encoded.",
                          "type": "string",
                          "format": "uri"
                        },
                        "country": {
                          "description": "Optional country of the postal address: an ISO 3166-1 alpha-2 code in capital letters, with \"UK\" for the United Kingdom, \"EL\" for Greece and \"EU\" for the European Union (ETSI TS 119 602 clause 6.1.5). Defaults to EU. Required on \"pid-providers\" and \"wallet-providers\" lists (Tables D.2 and E.2 a), which name the responsible EU Member State in memberState.",
                          "type": "string",
                          "enum": [
                            "AD",
                            "AE",
                            "AF",
                            "AG",
                            "AI",
                            "AL",
                            "AM",
                            "AO",
                            "AQ",
                            "AR",
                            "AS",
                            "AT",
                            "AU",
                            "AW",
                            "AX",
                            "AZ",
                            "BA",
                            "BB",
                            "BD",
                            "BE",
                            "BF",
                            "BG",
                            "BH",
                            "BI",
                            "BJ",
                            "BL",
                            "BM",
                            "BN",
                            "BO",
                            "BQ",
                            "BR",
                            "BS",
                            "BT",
                            "BV",
                            "BW",
                            "BY",
                            "BZ",
                            "CA",
                            "CC",
                            "CD",
                            "CF",
                            "CG",
                            "CH",
                            "CI",
                            "CK",
                            "CL",
                            "CM",
                            "CN",
                            "CO",
                            "CR",
                            "CU",
                            "CV",
                            "CW",
                            "CX",
                            "CY",
                            "CZ",
                            "DE",
                            "DJ",
                            "DK",
                            "DM",
                            "DO",
                            "DZ",
                            "EC",
                            "EE",
                            "EG",
                            "EH",
                            "EL",
                            "ER",
                            "ES",
                            "ET",
                            "EU",
                            "FI",
                            "FJ",
                            "FK",
                            "FM",
                            "FO",
                            "FR",
                            "GA",
                            "GD",
                            "GE",
                            "GF",
                            "GG",
                            "GH",
                            "GI",
                            "GL",
                            "GM",
                            "GN",
                            "GP",
                            "GQ",
                            "GS",
                            "GT",
                            "GU",
                            "GW",
                            "GY",
                            "HK",
                            "HM",
                            "HN",
                            "HR",
                            "HT",
                            "HU",
                            "ID",
                            "IE",
                            "IL",
                            "IM",
                            "IN",
                            "IO",
                            "IQ",
                            "IR",
                            "IS",
                            "IT",
                            "JE",
                            "JM",
                            "JO",
                            "JP",
                            "KE",
                            "KG",
                            "KH",
                            "KI",
                            "KM",
                            "KN",
                            "KP",
                            "KR",
                            "KW",
                            "KY",
                            "KZ",
                            "LA",
                            "LB",
                            "LC",
                            "LI",
                            "LK",
                            "LR",
                            "LS",
                            "LT",
                            "LU",
                            "LV",
                            "LY",
                            "MA",
                            "MC",
                            "MD",
                            "ME",
                            "MF",
                            "MG",
                            "MH",
                            "MK",
                            "ML",
                            "MM",
                            "MN",
                            "MO",
                            "MP",
                            "MQ",
                            "MR",
                            "MS",
                            "MT",
                            "MU",
                            "MV",
                            "MW",
                            "MX",
                            "MY",
                            "MZ",
                            "NA",
                            "NC",
                            "NE",
                            "NF",
                            "NG",
                            "NI",
                            "NL",
                            "NO",
                            "NP",
                            "NR",
                            "NU",
                            "NZ",
                            "OM",
                            "PA",
                            "PE",
                            "PF",
                            "PG",
                            "PH",
                            "PK",
                            "PL",
                            "PM",
                            "PN",
                            "PR",
                            "PS",
                            "PT",
                            "PW",
                            "PY",
                            "QA",
                            "RE",
                            "RO",
                            "RS",
                            "RU",
                            "RW",
                            "SA",
                            "SB",
                            "SC",
                            "SD",
                            "SE",
                            "SG",
                            "SH",
                            "SI",
                            "SJ",
                            "SK",
                            "SL",
                            "SM",
                            "SN",
                            "SO",
                            "SR",
                            "SS",
                            "ST",
                            "SV",
                            "SX",
                            "SY",
                            "SZ",
                            "TC",
                            "TD",
                            "TF",
                            "TG",
                            "TH",
                            "TJ",
                            "TK",
                            "TL",
                            "TM",
                            "TN",
                            "TO",
                            "TR",
                            "TT",
                            "TV",
                            "TW",
                            "TZ",
                            "UA",
                            "UG",
                            "UK",
                            "UM",
                            "US",
                            "UY",
                            "UZ",
                            "VA",
                            "VC",
                            "VE",
                            "VG",
                            "VI",
                            "VN",
                            "VU",
                            "WF",
                            "WS",
                            "YE",
                            "YT",
                            "ZA",
                            "ZM",
                            "ZW"
                          ]
                        },
                        "locality": {
                          "description": "Optional locality or city.",
                          "type": "string"
                        },
                        "postalCode": {
                          "description": "Optional postal code.",
                          "type": "string"
                        },
                        "streetAddress": {
                          "description": "Optional street address. Required on \"pid-providers\" and \"wallet-providers\" lists (Tables D.2 and E.2 a).",
                          "type": "string"
                        },
                        "tradeName": {
                          "description": "Optional official registration identifier of the entity, for example its organizationIdentifier such as VATDE-123456789, published as TETradeName (ETSI TS 119 602 clause 6.5.2; Tables D.2 and E.2 require it where such an identifier exists).",
                          "type": "string",
                          "minLength": 1,
                          "maxLength": 512
                        },
                        "memberState": {
                          "description": "The EU Member State responsible for the provider, as ISO 3166-1 alpha-2 code (GR for Greece), published in TEInformationURI as http://uri.etsi.org/19602/ListOfTrustedEntities/PIDProvider/<code> or .../WalletProvider/<code> (ETSI TS 119 602 Tables D.2 and E.2 c). Required on \"pid-providers\" and \"wallet-providers\" lists and refused on others.",
                          "type": "string",
                          "enum": [
                            "AT",
                            "BE",
                            "BG",
                            "CY",
                            "CZ",
                            "DE",
                            "DK",
                            "EE",
                            "ES",
                            "FI",
                            "FR",
                            "GR",
                            "HR",
                            "HU",
                            "IE",
                            "IT",
                            "LT",
                            "LU",
                            "LV",
                            "MT",
                            "NL",
                            "PL",
                            "PT",
                            "RO",
                            "SE",
                            "SI",
                            "SK"
                          ]
                        },
                        "contactUri": {
                          "type": "string",
                          "pattern": "^(?:mailto:)?[A-Za-z0-9!$'*+_~-]+(?:\\.[A-Za-z0-9!$'*+_~-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$",
                          "description": "E-mail address of the entity, for example info@example.com or mailto:info@example.com, published as a mailto: URI in TEElectronicAddress (ETSI TS 119 602 clause 6.5.3.2). Use ASCII characters; write an internationalized domain in its xn-- form."
                        },
                        "website": {
                          "type": "string",
                          "pattern": "^https?:\\/\\/[^\\s/?#]+(?:[/?#]\\S*)?$",
                          "description": "Web site of the entity, an absolute http or https URI published in TEElectronicAddress (ETSI TS 119 602 clause 6.5.3.2). Write it as a URL parser serializes it, for example https://example.com/."
                        },
                        "phone": {
                          "description": "Optional telephone number of the entity in international form, for example +49-30-1234567 or tel:+49-30-1234567, published as a tel: URI in TEElectronicAddress (ETSI TS 119 602 clause 6.5.3.2). Required on \"pid-providers\" and \"wallet-providers\" lists (Tables D.2 and E.2).",
                          "type": "string",
                          "pattern": "^(?:tel:)?\\+(?:[0-9][().-]?){2,14}[0-9]$"
                        }
                      },
                      "required": [
                        "name",
                        "contactUri",
                        "website"
                      ],
                      "additionalProperties": false,
                      "description": "Entity metadata."
                    },
                    "walletSolution": {
                      "type": "object",
                      "properties": {
                        "name": {
                          "type": "string",
                          "minLength": 1,
                          "maxLength": 512,
                          "description": "Name of the wallet solution, published as ServiceName of both services of the entity (ETSI TS 119 602 Table E.3)."
                        },
                        "uniqueIdentifier": {
                          "type": "string",
                          "format": "uri",
                          "description": "Reference number of the wallet solution as an absolute URI, for example a URN, published in the ServiceUniqueIdentifier extension of both services (ETSI TS 119 602 clause 6.6.9.1 and Table E.3)."
                        }
                      },
                      "required": [
                        "name",
                        "uniqueIdentifier"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "required": [
                    "type",
                    "issuerCertPem",
                    "revocationCertPem",
                    "info"
                  ],
                  "additionalProperties": false
                }
              ]
            },
            "description": "One or more entities included in this trust list."
          },
          "data": {
            "description": "Optional additional custom payload data.",
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {}
          }
        },
        "required": [
          "scheme",
          "entities"
        ],
        "additionalProperties": false,
        "title": "TrustListCreateDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v4/CredentialConfigFile.schema.json",
    "title": "CredentialConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v4/CredentialConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CredentialConfigCreate"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CredentialConfigCreate": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Credential configuration identifier."
          },
          "description": {
            "description": "Optional description for operators and tooling.",
            "type": [
              "string",
              "null"
            ]
          },
          "config": {
            "type": "object",
            "properties": {
              "format": {
                "type": "string",
                "enum": [
                  "mso_mdoc",
                  "dc+sd-jwt"
                ],
                "description": "Credential format emitted by this configuration."
              },
              "display": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "locale": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Language tag of this entry, for example en-US. Each locale may appear once."
                    },
                    "name": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Credential name shown by wallets."
                    },
                    "description": {
                      "description": "Optional description of the credential for this locale.",
                      "type": "string"
                    },
                    "background_color": {
                      "description": "Optional background color for card-style rendering, as a CSS Color Level 3 numerical value: #rgb, #rrggbb, transparent, or lowercase rgb(), rgba(), hsl() or hsla() with comma-separated values. Without it, wallets use their own.",
                      "type": "string",
                      "pattern": "^(?:#(?:[0-9a-fA-F]{3}){1,2}|rgb\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *\\)|rgb\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|rgba\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|rgba\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|hsl\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|hsla\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|transparent)$"
                    },
                    "text_color": {
                      "description": "Optional text color for card-style rendering, as a CSS Color Level 3 numerical value: #rgb, #rrggbb, transparent, or lowercase rgb(), rgba(), hsl() or hsla() with comma-separated values. Without it, wallets use their own.",
                      "type": "string",
                      "pattern": "^(?:#(?:[0-9a-fA-F]{3}){1,2}|rgb\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *\\)|rgb\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|rgba\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|rgba\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|hsl\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|hsla\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|transparent)$"
                    },
                    "background_image": {
                      "description": "Optional background image.",
                      "type": "object",
                      "properties": {
                        "uri": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Image URI."
                        }
                      },
                      "required": [
                        "uri"
                      ],
                      "additionalProperties": false
                    },
                    "logo": {
                      "description": "Optional logo image.",
                      "type": "object",
                      "properties": {
                        "uri": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Image URI."
                        }
                      },
                      "required": [
                        "uri"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "required": [
                    "locale",
                    "name"
                  ],
                  "additionalProperties": false
                },
                "description": "Display metadata shown by wallets, one entry per locale."
              },
              "scope": {
                "description": "Optional OAuth scope associated with this credential type.",
                "type": "string"
              },
              "docType": {
                "description": "Optional mDoc document type.",
                "type": "string"
              },
              "keyAttestationsRequired": {
                "description": "Optional key attestation requirements.",
                "type": "object",
                "properties": {
                  "key_storage": {
                    "description": "Required key storage attestations.",
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "user_authentication": {
                    "description": "Required user authentication attestations.",
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  }
                },
                "additionalProperties": false
              },
              "proofTypesSupported": {
                "description": "Supported proof types for issuance requests.",
                "type": "array",
                "items": {
                  "type": "string",
                  "enum": [
                    "jwt",
                    "attestation"
                  ]
                }
              },
              "credentialReusePolicy": {
                "description": "Optional PID/EAA reuse policy published in credential metadata.",
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1
                  },
                  "options": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "details": {
                          "minItems": 1,
                          "type": "array",
                          "items": {
                            "type": "string",
                            "enum": [
                              "once_only",
                              "limited_time",
                              "limited-time",
                              "rotating-batch",
                              "per-relying-party"
                            ]
                          }
                        },
                        "batch_size": {
                          "type": "integer",
                          "minimum": 2,
                          "maximum": 9007199254740991
                        },
                        "reissue_trigger_unused": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 9007199254740991
                        },
                        "reissue_trigger_lifetime_left": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 9007199254740991
                        }
                      },
                      "required": [
                        "details"
                      ],
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "id"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "format",
              "display"
            ],
            "additionalProperties": false,
            "description": "Issuer metadata-facing credential configuration."
          },
          "fields": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/CredentialConfigCreate/$defs/__schema0"
            },
            "description": "Claim field definitions for credential issuance."
          },
          "attributeProviderId": {
            "description": "Optional attribute provider id used to resolve claim values.",
            "type": [
              "string",
              "null"
            ]
          },
          "webhookEndpointId": {
            "description": "Receives the wallet unit revocation webhook (revokeWithWalletUnit). Not used for notifications: they go to the webhook endpoint of the offer.",
            "type": [
              "string",
              "null"
            ]
          },
          "vct": {
            "description": "Optional VCT value or structured VCT metadata.",
            "anyOf": [
              {
                "type": "string"
              },
              {
                "type": "object",
                "properties": {
                  "vct": {
                    "description": "VCT identifier.",
                    "type": "string"
                  },
                  "name": {
                    "description": "Human-readable VCT name.",
                    "type": "string"
                  },
                  "description": {
                    "description": "Optional VCT description.",
                    "type": "string"
                  },
                  "extends": {
                    "description": "Optional base VCT reference.",
                    "type": "string"
                  },
                  "extends#integrity": {
                    "description": "Integrity hash for the extends reference.",
                    "type": "string"
                  },
                  "schema_uri": {
                    "description": "Optional schema URI for the VCT.",
                    "type": "string"
                  },
                  "schema_uri#integrity": {
                    "description": "Integrity hash for schema_uri.",
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "keyBinding": {
            "description": "Enable key binding requirements.",
            "type": "boolean"
          },
          "keyChainId": {
            "description": "Optional key chain id used for credential signing.",
            "type": "string",
            "minLength": 1
          },
          "statusManagement": {
            "description": "Enable status management for issued credentials.",
            "type": "boolean"
          },
          "activeCredentials": {
            "description": "Optional issuer-side policy limiting simultaneously active credentials per subject. Requires statusManagement.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "enabled": {
                    "type": "boolean",
                    "description": "Ensure a subject has at most one active credential of this configuration."
                  },
                  "tracking": {
                    "description": "How the subject's active credential set is tracked. Only 'internal' (pseudonymous, issuer-side) is currently supported.",
                    "type": "string",
                    "enum": [
                      "internal"
                    ]
                  }
                },
                "required": [
                  "enabled"
                ],
                "additionalProperties": false,
                "description": "Issuer-side policy limiting the number of simultaneously active credentials per subject."
              },
              {
                "type": "null"
              }
            ]
          },
          "revokeWithWalletUnit": {
            "description": "Revoke issued credentials when the wallet unit attestation (the key attestation of the proof) they were bound to is revoked. Requires statusManagement and config.keyAttestationsRequired.",
            "type": "boolean"
          },
          "iaeActions": {
            "description": "Interactive authorization steps (a presentation or a web flow) that the wallet completes, in order, before the credential is issued.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "oneOf": [
                    {
                      "type": "object",
                      "properties": {
                        "type": {
                          "type": "string",
                          "const": "openid4vp_presentation",
                          "description": "Trigger an OpenID4VP presentation action."
                        },
                        "label": {
                          "description": "Optional UI label for the action.",
                          "type": "string"
                        },
                        "presentationConfigId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Presentation configuration id to execute."
                        }
                      },
                      "required": [
                        "type",
                        "presentationConfigId"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "type": {
                          "type": "string",
                          "const": "redirect_to_web",
                          "description": "Trigger a redirect-to-web action."
                        },
                        "label": {
                          "description": "Optional UI label for the action.",
                          "type": "string"
                        },
                        "url": {
                          "type": "string",
                          "format": "uri",
                          "description": "Destination URL for the redirect action."
                        },
                        "callbackUrl": {
                          "description": "Optional callback URL after redirect completion.",
                          "type": "string",
                          "format": "uri"
                        },
                        "description": {
                          "description": "Optional action description.",
                          "type": "string"
                        }
                      },
                      "required": [
                        "type",
                        "url"
                      ],
                      "additionalProperties": false
                    }
                  ],
                  "description": "In-app experience action definitions."
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "sdJwtTrustFormat": {
            "description": "Trust format used for SD-JWT verification metadata.",
            "anyOf": [
              {
                "type": "string",
                "enum": [
                  "x5c",
                  "federation"
                ]
              },
              {
                "type": "null"
              }
            ]
          },
          "lifeTime": {
            "description": "Credential lifetime in seconds.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "schemaMeta": {
            "description": "Optional schema metadata and trust bindings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "id": {
                    "description": "Optional schema metadata identifier.",
                    "type": "string"
                  },
                  "name": {
                    "description": "Optional schema metadata name.",
                    "type": "string"
                  },
                  "version": {
                    "type": "string",
                    "description": "Schema metadata version."
                  },
                  "rulebookURI": {
                    "description": "Optional rulebook URI reference.",
                    "type": "string"
                  },
                  "attestationLoS": {
                    "type": "string",
                    "enum": [
                      "iso_18045_high",
                      "iso_18045_moderate",
                      "iso_18045_enhanced-basic",
                      "iso_18045_basic"
                    ],
                    "description": "Assurance level for attestation requirements."
                  },
                  "bindingType": {
                    "type": "string",
                    "enum": [
                      "claim",
                      "key",
                      "biometric",
                      "none"
                    ],
                    "description": "Subject binding type."
                  },
                  "schemaURIs": {
                    "description": "Optional schema URI entries.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "credentialConfigId": {
                          "description": "Optional credential configuration id this schema URI applies to.",
                          "type": "string"
                        },
                        "format": {
                          "description": "Optional credential format for this schema URI.",
                          "type": "string"
                        },
                        "uri": {
                          "description": "Schema URI reference.",
                          "type": "string"
                        },
                        "meta": {
                          "description": "Optional metadata attached to the schema URI.",
                          "type": "object",
                          "propertyNames": {
                            "type": "string"
                          },
                          "additionalProperties": {}
                        }
                      },
                      "additionalProperties": false
                    }
                  },
                  "trustedAuthorities": {
                    "description": "Optional trusted authority entries.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "trustListId": {
                          "description": "Optional trust list id.",
                          "type": "string"
                        },
                        "frameworkType": {
                          "description": "Trust framework type. `x509` takes a root certificate in `value` and no `verificationMethod`.",
                          "type": "string",
                          "enum": [
                            "aki",
                            "etsi_tl",
                            "openid_federation",
                            "x509"
                          ]
                        },
                        "value": {
                          "description": "Framework-specific authority value, for example the trust list URL for `etsi_tl` or the root certificate (base64 DER or PEM) for `x509`.",
                          "type": "string"
                        },
                        "verificationMethod": {
                          "description": "Verification method descriptor.",
                          "anyOf": [
                            {
                              "type": "object",
                              "propertyNames": {
                                "type": "string"
                              },
                              "additionalProperties": {}
                            },
                            {
                              "type": "string"
                            }
                          ]
                        }
                      },
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "version",
                  "attestationLoS",
                  "bindingType"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "embeddedDisclosurePolicy": {
            "description": "Optional embedded disclosure policy.",
            "anyOf": [
              {
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "attestationBased",
                        "description": "Attestation-based policy discriminator."
                      },
                      "values": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "properties": {
                            "claims": {
                              "description": "Claims constraints considered by policy evaluation.",
                              "type": "array",
                              "items": {}
                            },
                            "credentials": {
                              "type": "array",
                              "items": {},
                              "description": "Credential constraints considered by policy evaluation."
                            },
                            "credential_sets": {
                              "description": "Optional credential set constraints.",
                              "type": "array",
                              "items": {}
                            }
                          },
                          "required": [
                            "credentials"
                          ],
                          "additionalProperties": false
                        },
                        "description": "Attestation requirements used for policy enforcement."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "none",
                        "description": "No disclosure policy enforcement."
                      }
                    },
                    "required": [
                      "policy"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "allowList",
                        "description": "Allow-list based policy discriminator."
                      },
                      "values": {
                        "type": "array",
                        "items": {
                          "type": "string"
                        },
                        "description": "Allowed values for policy checks."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "rootOfTrust",
                        "description": "Root-of-trust policy discriminator."
                      },
                      "values": {
                        "type": "string",
                        "description": "Root-of-trust identifier or reference."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "Embedded disclosure policy configuration."
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "id",
          "config",
          "fields"
        ],
        "additionalProperties": false,
        "description": "Payload for creating credential issuance configuration.",
        "$defs": {
          "__schema0": {
            "type": "object",
            "properties": {
              "path": {
                "type": "array",
                "items": {
                  "type": [
                    "string",
                    "number",
                    "null"
                  ]
                },
                "description": "Path to this claim inside the credential payload."
              },
              "type": {
                "type": "string",
                "enum": [
                  "string",
                  "number",
                  "integer",
                  "boolean",
                  "object",
                  "array"
                ],
                "description": "Data type of the claim value."
              },
              "defaultValue": {
                "description": "Optional default value for this field."
              },
              "mandatory": {
                "description": "Whether the field is required at issuance time.",
                "type": "boolean"
              },
              "disclosable": {
                "description": "Whether the claim is selectively disclosable.",
                "type": "boolean"
              },
              "namespace": {
                "description": "Optional namespace for claim grouping.",
                "type": "string"
              },
              "display": {
                "description": "Localized display metadata for this field.",
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "locale": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Locale tag for the display entry."
                    },
                    "name": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Human-readable field name."
                    },
                    "description": {
                      "description": "Optional field description for this locale.",
                      "type": "string"
                    }
                  },
                  "required": [
                    "locale",
                    "name"
                  ],
                  "additionalProperties": false
                }
              },
              "constraints": {
                "description": "Optional JSON Schema 2020-12 validation keywords for the claim value. Only the JSON Schema keywords listed under Constraints in the claims documentation are accepted (validation keywords such as pattern, minLength or enum, subschemas such as items or properties, and annotations); other keys, such as format or $ref, are refused.",
                "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
              },
              "children": {
                "description": "Nested child claim definitions for object or array fields.",
                "type": "array",
                "items": {
                  "$ref": "#/$defs/CredentialConfigCreate/$defs/__schema0"
                }
              }
            },
            "required": [
              "path",
              "type"
            ],
            "additionalProperties": false
          },
          "ClaimConstraints": {
            "type": "object",
            "properties": {
              "type": {},
              "enum": {},
              "const": {},
              "multipleOf": {},
              "maximum": {},
              "exclusiveMaximum": {},
              "minimum": {},
              "exclusiveMinimum": {},
              "maxLength": {},
              "minLength": {},
              "pattern": {},
              "maxItems": {},
              "minItems": {},
              "uniqueItems": {},
              "maxContains": {},
              "minContains": {},
              "maxProperties": {},
              "minProperties": {},
              "required": {},
              "dependentRequired": {},
              "title": {},
              "description": {},
              "default": {},
              "examples": {},
              "deprecated": {},
              "readOnly": {},
              "writeOnly": {},
              "$comment": {},
              "items": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "contains": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "additionalProperties": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "propertyNames": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "not": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "if": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "then": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "else": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "unevaluatedItems": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "unevaluatedProperties": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "prefixItems": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "allOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "anyOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "oneOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "properties": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "patternProperties": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "dependentSchemas": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              }
            },
            "additionalProperties": false
          }
        },
        "title": "CredentialConfigCreate"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v4/IssuanceConfigFile.schema.json",
    "title": "IssuanceConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v4/IssuanceConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "$ref": "#/$defs/IssuanceConfig"
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "IssuanceConfig": {
        "type": "object",
        "properties": {
          "batchSize": {
            "description": "Optional issuance batch size.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "dPopRequired": {
            "description": "Require DPoP proofs for issuance endpoints.",
            "type": "boolean"
          },
          "walletAttestationRequired": {
            "description": "Default wallet attestation requirement for managed authorization servers.",
            "type": "boolean"
          },
          "walletProviderTrustLists": {
            "description": "Shared wallet provider trust lists for key attestations and default authorization server wallet authentication.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "trustListId": {
                  "type": "string",
                  "minLength": 1
                },
                "url": {
                  "description": "URL of the wallet provider trust list.",
                  "type": "string",
                  "format": "uri"
                },
                "verifierKey": {
                  "description": "Optional verifier key material used for trust list verification.",
                  "type": "object",
                  "propertyNames": {
                    "type": "string"
                  },
                  "additionalProperties": {}
                },
                "verifierKeyPem": {
                  "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                  "type": "string",
                  "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                },
                "verifierX509Der": {
                  "description": "Optional verifier certificate in DER/base64 form.",
                  "type": "string"
                }
              },
              "additionalProperties": false
            }
          },
          "walletAttestationStatusCheckMode": {
            "description": "Default status check mode for wallet attestations at managed authorization servers: strict, best_effort (default) or disabled.",
            "anyOf": [
              {
                "type": "string",
                "enum": [
                  "strict",
                  "best_effort",
                  "disabled"
                ]
              },
              {
                "type": "null"
              }
            ]
          },
          "signingKeyId": {
            "description": "Default signing key chain id for credential issuance.",
            "type": "string",
            "minLength": 1
          },
          "authorizationServers": {
            "minItems": 1,
            "type": "array",
            "items": {
              "oneOf": [
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "external",
                      "description": "Use an externally managed authorization server."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "issuer": {
                      "type": "string",
                      "format": "uri",
                      "description": "Issuer URL for the external authorization server."
                    },
                    "sessionBinding": {
                      "description": "Explicit mapping from an external access-token claim to an existing issuance session.",
                      "type": "object",
                      "properties": {
                        "method": {
                          "type": "string",
                          "const": "access_token_claim",
                          "description": "Read the correlation value from a configured access-token claim."
                        },
                        "claim": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Claim name that contains the issuance-session correlation value."
                        }
                      },
                      "required": [
                        "method",
                        "claim"
                      ],
                      "additionalProperties": false
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "issuer"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "oid4vp",
                      "description": "Use OID4VP-based authorization server chaining."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "presentationConfigId": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Presentation configuration id used during authorization."
                    },
                    "immediateWalletRedirect": {
                      "description": "Redirect wallets immediately after authorization response creation.",
                      "type": "boolean"
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "walletAttestationStatusCheckMode": {
                      "description": "Status check mode for wallet attestations at this authorization server. Omit to inherit the issuance default.",
                      "type": "string",
                      "enum": [
                        "strict",
                        "best_effort",
                        "disabled"
                      ]
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "presentationConfigId"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "chained",
                      "description": "Use upstream OIDC as authorization source."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "upstream": {
                      "type": "object",
                      "properties": {
                        "issuer": {
                          "type": "string",
                          "format": "uri",
                          "description": "Upstream OIDC issuer URL."
                        },
                        "clientId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Client id for upstream OIDC authentication."
                        },
                        "clientSecret": {
                          "description": "Optional client secret for upstream OIDC authentication.",
                          "type": "string",
                          "minLength": 1
                        },
                        "scopes": {
                          "description": "Optional scopes requested from the upstream issuer.",
                          "type": "array",
                          "items": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "required": [
                        "issuer",
                        "clientId"
                      ],
                      "additionalProperties": false,
                      "description": "Upstream OIDC connection settings."
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "walletAttestationStatusCheckMode": {
                      "description": "Status check mode for wallet attestations at this authorization server. Omit to inherit the issuance default.",
                      "type": "string",
                      "enum": [
                        "strict",
                        "best_effort",
                        "disabled"
                      ]
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "upstream"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "built-in",
                      "description": "Use EUDIPLO built-in authorization server."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "walletAttestationStatusCheckMode": {
                      "description": "Status check mode for wallet attestations at this authorization server. Omit to inherit the issuance default.",
                      "type": "string",
                      "enum": [
                        "strict",
                        "best_effort",
                        "disabled"
                      ]
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id"
                  ],
                  "additionalProperties": false
                }
              ],
              "description": "Supported authorization server configurations."
            },
            "description": "Configured authorization server entries."
          },
          "federation": {
            "description": "Optional OpenID Federation settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "role": {
                    "description": "Federation role for this issuer.",
                    "type": "string",
                    "enum": [
                      "trust_anchor",
                      "intermediate",
                      "leaf"
                    ]
                  },
                  "mode": {
                    "description": "Federation operation mode.",
                    "type": "string",
                    "enum": [
                      "federation-only",
                      "hybrid"
                    ]
                  },
                  "entityId": {
                    "description": "Optional local federation entity id.",
                    "type": "string"
                  },
                  "enforceSigningPolicy": {
                    "description": "Enforce strict signing policy checks.",
                    "type": "boolean"
                  },
                  "cacheTtlSeconds": {
                    "description": "Cache time-to-live for federation metadata in seconds.",
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 9007199254740991
                  },
                  "trustAnchors": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "entityId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Federation trust anchor entity id."
                        },
                        "entityConfigurationUri": {
                          "type": "string",
                          "format": "uri",
                          "description": "Entity configuration URI for the trust anchor."
                        }
                      },
                      "required": [
                        "entityId",
                        "entityConfigurationUri"
                      ],
                      "additionalProperties": false
                    },
                    "description": "Federation trust anchors."
                  }
                },
                "required": [
                  "trustAnchors"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "registrationCertificate": {
            "description": "Optional registration certificate settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "enabled": {
                    "description": "Enable issuer registration certificate support.",
                    "type": "boolean"
                  },
                  "mode": {
                    "description": "How registration certificate data is provided.",
                    "type": "string",
                    "enum": [
                      "import",
                      "generate"
                    ]
                  },
                  "jwt": {
                    "description": "Optional registration certificate JWT when using import mode.",
                    "type": "string"
                  },
                  "privacyPolicy": {
                    "description": "Optional privacy policy URI.",
                    "type": "string"
                  },
                  "supportUri": {
                    "description": "Optional support URI.",
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "display": {
            "description": "Localized issuer metadata shown to wallets.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "name": {
                  "description": "Issuer display name.",
                  "type": "string"
                },
                "locale": {
                  "description": "Locale tag for this display entry.",
                  "type": "string"
                },
                "logo": {
                  "description": "Optional issuer logo metadata.",
                  "type": "object",
                  "properties": {
                    "uri": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Logo URI."
                    },
                    "alt_text": {
                      "description": "Optional localized alternative text.",
                      "type": "string"
                    }
                  },
                  "required": [
                    "uri"
                  ],
                  "additionalProperties": {}
                }
              },
              "additionalProperties": {}
            }
          },
          "notificationEndpointEnabled": {
            "description": "Whether the OID4VCI notification endpoint is exposed for this issuance configuration.",
            "type": "boolean"
          },
          "credentialResponseEncryption": {
            "description": "Enable encrypted credential responses.",
            "type": "boolean"
          },
          "credentialRequestEncryption": {
            "description": "Require encrypted credential requests.",
            "type": "boolean"
          },
          "txCodeMaxAttempts": {
            "description": "Maximum verification attempts for transaction codes. Null resets to defaults.",
            "anyOf": [
              {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          },
          "offerLifetimeSeconds": {
            "description": "Default lifetime of credential offers in seconds. Can be overridden per offer request. Null or unset: offers do not expire.",
            "anyOf": [
              {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "authorizationServers"
        ],
        "additionalProperties": false,
        "title": "IssuanceConfig"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v4/KeyChainConfigFile.schema.json",
    "title": "KeyChainConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v4/KeyChainConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ]
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "description": {
            "type": "string"
          },
          "usageType": {
            "type": "string",
            "enum": [
              "access",
              "authorizationServer",
              "attestation",
              "trustList",
              "statusList",
              "federation",
              "encrypt"
            ]
          },
          "type": {
            "description": "Key chain type. For a `private-jwk` key source without `activeJwk`, `standalone` makes `jwk` the signing key and `crt` its chain, leaf first; `internalChain` makes `jwk` a CA key and the last `crt` entry its CA certificate (created if `crt` is omitted), and the import generates a new signing key with a certificate issued by it. Without `type`, `jwk` is a CA key only if `rotationPolicy.enabled` is true and `crt` is not a single self-signed certificate that is not a CA. For `regenerate`, it is the type of the new key chain and must equal `keySource.keyChainType` if both are set. For the other key sources, it must match the key chain they describe.",
            "type": "string",
            "enum": [
              "standalone",
              "internalChain"
            ]
          },
          "keySource": {
            "oneOf": [
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "private-jwk"
                  },
                  "jwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string",
                        "description": "Key type (for example EC)."
                      },
                      "x": {
                        "type": "string",
                        "description": "Elliptic curve public x coordinate."
                      },
                      "y": {
                        "type": "string",
                        "description": "Elliptic curve public y coordinate."
                      },
                      "crv": {
                        "type": "string",
                        "description": "Elliptic curve name."
                      },
                      "d": {
                        "type": "string",
                        "description": "Private key value."
                      },
                      "alg": {
                        "description": "Optional algorithm hint.",
                        "type": "string"
                      },
                      "kid": {
                        "description": "Optional key identifier.",
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv",
                      "d"
                    ],
                    "additionalProperties": false
                  },
                  "activeJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string",
                        "description": "Key type (for example EC)."
                      },
                      "x": {
                        "type": "string",
                        "description": "Elliptic curve public x coordinate."
                      },
                      "y": {
                        "type": "string",
                        "description": "Elliptic curve public y coordinate."
                      },
                      "crv": {
                        "type": "string",
                        "description": "Elliptic curve name."
                      },
                      "d": {
                        "type": "string",
                        "description": "Private key value."
                      },
                      "alg": {
                        "description": "Optional algorithm hint.",
                        "type": "string"
                      },
                      "kid": {
                        "description": "Optional key identifier.",
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv",
                      "d"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "type",
                  "jwk"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "external-reference"
                  },
                  "provider": {
                    "type": "string"
                  },
                  "externalKeyId": {
                    "type": "string"
                  },
                  "publicJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string"
                      },
                      "x": {
                        "type": "string"
                      },
                      "y": {
                        "type": "string"
                      },
                      "crv": {
                        "type": "string"
                      },
                      "alg": {
                        "type": "string"
                      },
                      "kid": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv"
                    ],
                    "additionalProperties": false
                  },
                  "activeExternalKeyId": {
                    "type": "string"
                  },
                  "activePublicJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string"
                      },
                      "x": {
                        "type": "string"
                      },
                      "y": {
                        "type": "string"
                      },
                      "crv": {
                        "type": "string"
                      },
                      "alg": {
                        "type": "string"
                      },
                      "kid": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "type",
                  "provider",
                  "externalKeyId",
                  "publicJwk"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "required"
                  },
                  "publicJwk": {
                    "type": "object",
                    "properties": {
                      "kty": {
                        "type": "string"
                      },
                      "x": {
                        "type": "string"
                      },
                      "y": {
                        "type": "string"
                      },
                      "crv": {
                        "type": "string"
                      },
                      "alg": {
                        "type": "string"
                      },
                      "kid": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "kty",
                      "x",
                      "y",
                      "crv"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "type"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "regenerate"
                  },
                  "keyChainType": {
                    "type": "string",
                    "enum": [
                      "standalone",
                      "internalChain"
                    ]
                  }
                },
                "required": [
                  "type"
                ],
                "additionalProperties": false
              }
            ]
          },
          "crt": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "activeCertificate": {
            "description": "Active certificate for an internal key chain.",
            "type": "string"
          },
          "kmsProvider": {
            "type": "string"
          },
          "rotationPolicy": {
            "type": "object",
            "properties": {
              "enabled": {
                "type": "boolean"
              },
              "intervalDays": {
                "anyOf": [
                  {
                    "type": "number",
                    "minimum": 1,
                    "maximum": 3650
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "certValidityDays": {
                "anyOf": [
                  {
                    "type": "number",
                    "minimum": 1,
                    "maximum": 3650
                  },
                  {
                    "type": "null"
                  }
                ]
              }
            },
            "required": [
              "enabled"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "usageType",
          "keySource"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "$schema",
      "metadata",
      "spec"
    ],
    "additionalProperties": false
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v4/PresentationConfigFile.schema.json",
    "title": "PresentationConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v4/PresentationConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/PresentationConfigCreateDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "PresentationConfigCreateDto": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Presentation configuration identifier."
          },
          "description": {
            "description": "Optional presentation configuration description.",
            "type": [
              "string",
              "null"
            ]
          },
          "lifeTime": {
            "description": "Presentation request lifetime in seconds.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "skewSeconds": {
            "description": "Clock skew tolerance in seconds.",
            "type": "integer",
            "minimum": 0,
            "maximum": 9007199254740991
          },
          "statusCheckMode": {
            "description": "Revocation/status check mode.",
            "type": "string",
            "enum": [
              "strict",
              "best_effort",
              "disabled"
            ]
          },
          "dcql_query": {
            "type": "object",
            "properties": {
              "credentials": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "oneOf": [
                    {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "minLength": 1,
                          "pattern": "^[A-Za-z0-9_-]+$",
                          "description": "Credential query identifier."
                        },
                        "multiple": {
                          "description": "Allow multiple matching credentials.",
                          "type": "boolean"
                        },
                        "claim_sets": {
                          "description": "Optional claim set constraints.",
                          "type": "array",
                          "items": {
                            "type": "array",
                            "items": {
                              "type": "string"
                            }
                          }
                        },
                        "trusted_authorities": {
                          "description": "Optional trusted authority constraints.",
                          "type": "array",
                          "items": {
                            "oneOf": [
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "etsi_tl",
                                    "description": "Trusted authority type discriminator for ETSI trust lists."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "anyOf": [
                                        {
                                          "type": "object",
                                          "properties": {
                                            "format": {
                                              "description": "Format of the list: a List of Trusted Entities (ETSI TS 119 602) as JWT. Default.",
                                              "type": "string",
                                              "const": "lote"
                                            },
                                            "trustListId": {
                                              "description": "Optional trust list id reference.",
                                              "type": "string"
                                            },
                                            "url": {
                                              "description": "Optional trust list URL reference.",
                                              "anyOf": [
                                                {
                                                  "type": "string",
                                                  "format": "uri"
                                                },
                                                {
                                                  "type": "string",
                                                  "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                                }
                                              ]
                                            },
                                            "verifierKey": {
                                              "description": "Optional verifier key material.",
                                              "type": "object",
                                              "propertyNames": {
                                                "type": "string"
                                              },
                                              "additionalProperties": {}
                                            },
                                            "verifierX509Der": {
                                              "description": "Optional verifier certificate in DER/base64 form.",
                                              "type": "string"
                                            }
                                          },
                                          "additionalProperties": false
                                        },
                                        {
                                          "type": "object",
                                          "properties": {
                                            "format": {
                                              "type": "string",
                                              "const": "trusted-list",
                                              "description": "Format of the list: an ETSI TS 119 612 Trusted List or list of trusted lists as XML."
                                            },
                                            "url": {
                                              "anyOf": [
                                                {
                                                  "type": "string",
                                                  "format": "uri"
                                                },
                                                {
                                                  "type": "string",
                                                  "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                                }
                                              ],
                                              "description": "URL of the Trusted List, or of a list of trusted lists (LOTL) whose national lists are followed."
                                            },
                                            "signingCertificates": {
                                              "minItems": 1,
                                              "type": "array",
                                              "items": {
                                                "type": "string",
                                                "minLength": 1,
                                                "pattern": "^[A-Za-z0-9+/\\s]+={0,2}$"
                                              },
                                              "description": "Base64 DER certificates one of which must have signed the list: for a list of trusted lists, the signing certificates its operator publishes; for a national list, its scheme operator certificates."
                                            },
                                            "schemeTerritories": {
                                              "description": "For a list of trusted lists: the SchemeTerritory values of the national lists to follow, such as DE. All when absent.",
                                              "minItems": 1,
                                              "type": "array",
                                              "items": {
                                                "type": "string",
                                                "minLength": 1
                                              }
                                            }
                                          },
                                          "required": [
                                            "format",
                                            "url",
                                            "signingCertificates"
                                          ],
                                          "additionalProperties": false
                                        }
                                      ],
                                      "description": "Reference to a trust list used for authority verification."
                                    },
                                    "description": "Trust list references for ETSI TL verification."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "openid_federation",
                                    "description": "Trusted authority type discriminator for OpenID Federation."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "string"
                                    },
                                    "description": "OpenID Federation authority identifiers."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              }
                            ]
                          }
                        },
                        "format": {
                          "type": "string",
                          "const": "dc+sd-jwt",
                          "description": "Credential format discriminator."
                        },
                        "meta": {
                          "type": "object",
                          "properties": {
                            "vct_values": {
                              "minItems": 1,
                              "type": "array",
                              "items": {
                                "type": "string"
                              },
                              "description": "Accepted VCT values."
                            }
                          },
                          "required": [
                            "vct_values"
                          ],
                          "additionalProperties": false
                        },
                        "claims": {
                          "description": "Optional claim-level constraints.",
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "id": {
                                "description": "Optional claim query id.",
                                "type": "string"
                              },
                              "path": {
                                "type": "array",
                                "items": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "description": "Path to the claim value in presented credentials."
                              },
                              "values": {
                                "description": "Optional allowed values for the claim. A disclosed value must equal one of them in type and value.",
                                "minItems": 1,
                                "type": "array",
                                "items": {
                                  "anyOf": [
                                    {
                                      "type": "string"
                                    },
                                    {
                                      "type": "integer",
                                      "minimum": -9007199254740991,
                                      "maximum": 9007199254740991
                                    },
                                    {
                                      "type": "boolean"
                                    }
                                  ]
                                }
                              }
                            },
                            "required": [
                              "path"
                            ],
                            "additionalProperties": false
                          }
                        }
                      },
                      "required": [
                        "id",
                        "format",
                        "meta"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "minLength": 1,
                          "pattern": "^[A-Za-z0-9_-]+$",
                          "description": "Credential query identifier."
                        },
                        "multiple": {
                          "description": "Allow multiple matching credentials.",
                          "type": "boolean"
                        },
                        "claim_sets": {
                          "description": "Optional claim set constraints.",
                          "type": "array",
                          "items": {
                            "type": "array",
                            "items": {
                              "type": "string"
                            }
                          }
                        },
                        "trusted_authorities": {
                          "description": "Optional trusted authority constraints.",
                          "type": "array",
                          "items": {
                            "oneOf": [
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "etsi_tl",
                                    "description": "Trusted authority type discriminator for ETSI trust lists."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "anyOf": [
                                        {
                                          "type": "object",
                                          "properties": {
                                            "format": {
                                              "description": "Format of the list: a List of Trusted Entities (ETSI TS 119 602) as JWT. Default.",
                                              "type": "string",
                                              "const": "lote"
                                            },
                                            "trustListId": {
                                              "description": "Optional trust list id reference.",
                                              "type": "string"
                                            },
                                            "url": {
                                              "description": "Optional trust list URL reference.",
                                              "anyOf": [
                                                {
                                                  "type": "string",
                                                  "format": "uri"
                                                },
                                                {
                                                  "type": "string",
                                                  "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                                }
                                              ]
                                            },
                                            "verifierKey": {
                                              "description": "Optional verifier key material.",
                                              "type": "object",
                                              "propertyNames": {
                                                "type": "string"
                                              },
                                              "additionalProperties": {}
                                            },
                                            "verifierX509Der": {
                                              "description": "Optional verifier certificate in DER/base64 form.",
                                              "type": "string"
                                            }
                                          },
                                          "additionalProperties": false
                                        },
                                        {
                                          "type": "object",
                                          "properties": {
                                            "format": {
                                              "type": "string",
                                              "const": "trusted-list",
                                              "description": "Format of the list: an ETSI TS 119 612 Trusted List or list of trusted lists as XML."
                                            },
                                            "url": {
                                              "anyOf": [
                                                {
                                                  "type": "string",
                                                  "format": "uri"
                                                },
                                                {
                                                  "type": "string",
                                                  "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                                }
                                              ],
                                              "description": "URL of the Trusted List, or of a list of trusted lists (LOTL) whose national lists are followed."
                                            },
                                            "signingCertificates": {
                                              "minItems": 1,
                                              "type": "array",
                                              "items": {
                                                "type": "string",
                                                "minLength": 1,
                                                "pattern": "^[A-Za-z0-9+/\\s]+={0,2}$"
                                              },
                                              "description": "Base64 DER certificates one of which must have signed the list: for a list of trusted lists, the signing certificates its operator publishes; for a national list, its scheme operator certificates."
                                            },
                                            "schemeTerritories": {
                                              "description": "For a list of trusted lists: the SchemeTerritory values of the national lists to follow, such as DE. All when absent.",
                                              "minItems": 1,
                                              "type": "array",
                                              "items": {
                                                "type": "string",
                                                "minLength": 1
                                              }
                                            }
                                          },
                                          "required": [
                                            "format",
                                            "url",
                                            "signingCertificates"
                                          ],
                                          "additionalProperties": false
                                        }
                                      ],
                                      "description": "Reference to a trust list used for authority verification."
                                    },
                                    "description": "Trust list references for ETSI TL verification."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "openid_federation",
                                    "description": "Trusted authority type discriminator for OpenID Federation."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "string"
                                    },
                                    "description": "OpenID Federation authority identifiers."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              }
                            ]
                          }
                        },
                        "format": {
                          "type": "string",
                          "const": "mso_mdoc",
                          "description": "Credential format discriminator."
                        },
                        "meta": {
                          "type": "object",
                          "properties": {
                            "doctype_value": {
                              "type": "string",
                              "minLength": 1,
                              "description": "Expected mDoc doctype value."
                            }
                          },
                          "required": [
                            "doctype_value"
                          ],
                          "additionalProperties": false
                        },
                        "claims": {
                          "description": "Optional mDoc claim-level constraints.",
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "id": {
                                "description": "Optional claim query id.",
                                "type": "string"
                              },
                              "path": {
                                "type": "array",
                                "items": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "description": "Path to the claim value in presented credentials."
                              },
                              "values": {
                                "description": "Optional allowed values for the claim. A disclosed value must equal one of them in type and value.",
                                "minItems": 1,
                                "type": "array",
                                "items": {
                                  "anyOf": [
                                    {
                                      "type": "string"
                                    },
                                    {
                                      "type": "integer",
                                      "minimum": -9007199254740991,
                                      "maximum": 9007199254740991
                                    },
                                    {
                                      "type": "boolean"
                                    }
                                  ]
                                }
                              },
                              "intent_to_retain": {
                                "description": "Whether relying party intends to retain the claim.",
                                "type": "boolean"
                              }
                            },
                            "required": [
                              "path"
                            ],
                            "additionalProperties": false
                          }
                        }
                      },
                      "required": [
                        "id",
                        "format",
                        "meta"
                      ],
                      "additionalProperties": false
                    }
                  ]
                },
                "description": "Credential queries requested by the verifier."
              },
              "credential_sets": {
                "description": "Optional higher-level credential set requirements.",
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "options": {
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "minItems": 1,
                        "type": "array",
                        "items": {
                          "type": "string"
                        }
                      },
                      "description": "Alternative credential query id combinations."
                    },
                    "required": {
                      "description": "Whether this credential set is mandatory.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "options"
                  ],
                  "additionalProperties": false
                }
              }
            },
            "required": [
              "credentials"
            ],
            "additionalProperties": false,
            "description": "DCQL query defining requested credentials and claims."
          },
          "transaction_data": {
            "description": "Optional transaction data descriptors.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "description": "Transaction data type identifier."
                    },
                    "credential_ids": {
                      "type": "array",
                      "items": {
                        "type": "string"
                      },
                      "description": "Credential query ids this transaction data applies to."
                    },
                    "payload": {
                      "description": "Transaction details. Required for TS12 SCA transaction data."
                    }
                  },
                  "required": [
                    "type",
                    "credential_ids"
                  ],
                  "additionalProperties": {}
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "registration_cert": {
            "description": "Optional registration certificate request settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string"
                  },
                  "body": {
                    "type": "object",
                    "properties": {
                      "privacy_policy": {
                        "type": "string"
                      },
                      "support_uri": {
                        "type": "string"
                      },
                      "intermediary": {
                        "type": "string"
                      },
                      "purpose": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "properties": {
                            "lang": {
                              "type": "string"
                            },
                            "content": {
                              "type": "string"
                            }
                          },
                          "required": [
                            "lang",
                            "content"
                          ],
                          "additionalProperties": false
                        }
                      },
                      "credentials": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "propertyNames": {
                            "type": "string"
                          },
                          "additionalProperties": {}
                        }
                      },
                      "provides_attestations": {
                        "type": "array",
                        "items": {
                          "type": "string",
                          "minLength": 1
                        }
                      }
                    },
                    "additionalProperties": false
                  },
                  "jwt": {
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "registrationCertImportJwt": {
            "description": "Optional imported registration certificate JWT.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertImportId": {
            "description": "Optional registrar-side registration certificate id.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodyPrivacyPolicy": {
            "description": "Optional registration certificate privacy policy URI.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodySupportUri": {
            "description": "Optional registration certificate support URI.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodyIntermediary": {
            "description": "Optional registration certificate intermediary.",
            "type": [
              "string",
              "null"
            ]
          },
          "registrationCertBodyPurpose": {
            "description": "Optional registration certificate purpose entries.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "lang": {
                      "type": "string"
                    },
                    "content": {
                      "type": "string"
                    }
                  },
                  "additionalProperties": false
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "webhookEndpointId": {
            "description": "Optional webhook endpoint id for presentation callbacks.",
            "type": [
              "string",
              "null"
            ]
          },
          "attached": {
            "description": "Optional attachments included with presentation requests.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "format": {
                      "type": "string",
                      "description": "Attachment format identifier."
                    },
                    "data": {
                      "description": "Attachment payload."
                    },
                    "credential_ids": {
                      "description": "Optional credential query ids bound to this attachment.",
                      "type": "array",
                      "items": {
                        "type": "string"
                      }
                    }
                  },
                  "required": [
                    "format",
                    "data"
                  ],
                  "additionalProperties": false
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "redirectUri": {
            "description": "Optional redirect URI after presentation completion.",
            "type": [
              "string",
              "null"
            ]
          },
          "accessKeyChainId": {
            "description": "Optional key chain id for access token/auth operations.",
            "type": [
              "string",
              "null"
            ]
          },
          "allowedOrigins": {
            "description": "Origins (http(s)://host[:port]) of the web pages allowed to request this presentation over the Digital Credentials API. When set, dc-api and iso-18013-7 offers are refused for any other expected_origin, and an offer without expected_origin uses the only listed origin. Unset: any expected_origin is accepted. Not used for uri requests.",
            "anyOf": [
              {
                "maxItems": 100,
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^(?:https:\\/\\/(?:[a-z0-9.-]+|\\[[0-9a-f:.]+\\])(?::(?:[1-9]|[1-9][0-9]|[1-35-9][0-9]{2}|4[0-35-9][0-9]|44[0-24-9]|[1-9][0-9]{3,4}))?|http:\\/\\/(?:[a-z0-9.-]+|\\[[0-9a-f:.]+\\])(?::(?:[1-9]|[1-79][0-9]|8[1-9]|[1-9][0-9]{2,4}))?)$"
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "readerAuth": {
            "description": "Whether reader authentication is required for mDoc requests.",
            "type": [
              "boolean",
              "null"
            ]
          }
        },
        "required": [
          "id",
          "dcql_query"
        ],
        "additionalProperties": false,
        "title": "PresentationConfigCreateDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v4/TenantConfigFile.schema.json",
    "title": "TenantConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v4/TenantConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ]
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "type": "object",
        "properties": {
          "name": {
            "default": "EUDIPLO",
            "description": "Display name of the tenant.",
            "type": "string",
            "minLength": 1
          },
          "description": {
            "description": "Optional tenant description.",
            "type": "string",
            "minLength": 1
          },
          "sessionConfig": {
            "description": "Optional tenant-specific session storage configuration.",
            "type": "object",
            "properties": {
              "ttlSeconds": {
                "description": "Session time-to-live in seconds.",
                "type": "integer",
                "minimum": 60,
                "maximum": 9007199254740991
              },
              "cleanupMode": {
                "description": "Whether to fully delete or anonymize expired sessions.",
                "type": "string",
                "enum": [
                  "full",
                  "anonymize"
                ]
              }
            },
            "additionalProperties": false
          },
          "statusListConfig": {
            "description": "Optional tenant-specific status list defaults.",
            "type": "object",
            "properties": {
              "capacity": {
                "description": "Default status list capacity.",
                "type": "integer",
                "minimum": 100,
                "maximum": 9007199254740991
              },
              "bits": {
                "description": "Bits-per-status setting (1, 2, 4, or 8).",
                "anyOf": [
                  {
                    "type": "number",
                    "const": 1
                  },
                  {
                    "type": "number",
                    "const": 2
                  },
                  {
                    "type": "number",
                    "const": 4
                  },
                  {
                    "type": "number",
                    "const": 8
                  }
                ]
              },
              "ttl": {
                "description": "JWT TTL for status list tokens in seconds.",
                "type": "integer",
                "minimum": 60,
                "maximum": 9007199254740991
              },
              "immediateUpdate": {
                "description": "Regenerate status list JWTs immediately after status updates.",
                "type": "boolean"
              },
              "enableAggregation": {
                "description": "Include aggregation_uri in generated status list JWTs.",
                "type": "boolean"
              }
            },
            "additionalProperties": false
          }
        },
        "required": [
          "name"
        ],
        "additionalProperties": false,
        "description": "Payload used when importing tenant metadata from config files."
      }
    },
    "required": [
      "$schema",
      "metadata",
      "spec"
    ],
    "additionalProperties": false
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v5/CredentialConfigFile.schema.json",
    "title": "CredentialConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v5/CredentialConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CredentialConfigCreate"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CredentialConfigCreate": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Credential configuration identifier."
          },
          "description": {
            "description": "Optional description for operators and tooling.",
            "type": [
              "string",
              "null"
            ]
          },
          "config": {
            "type": "object",
            "properties": {
              "format": {
                "type": "string",
                "enum": [
                  "mso_mdoc",
                  "dc+sd-jwt"
                ],
                "description": "Credential format emitted by this configuration."
              },
              "display": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "locale": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Language tag of this entry, for example en-US. Each locale may appear once."
                    },
                    "name": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Credential name shown by wallets."
                    },
                    "description": {
                      "description": "Optional description of the credential for this locale.",
                      "type": "string"
                    },
                    "background_color": {
                      "description": "Optional background color for card-style rendering, as a CSS Color Level 3 numerical value: #rgb, #rrggbb, transparent, or lowercase rgb(), rgba(), hsl() or hsla() with comma-separated values. Without it, wallets use their own.",
                      "type": "string",
                      "pattern": "^(?:#(?:[0-9a-fA-F]{3}){1,2}|rgb\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *\\)|rgb\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|rgba\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|rgba\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|hsl\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|hsla\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|transparent)$"
                    },
                    "text_color": {
                      "description": "Optional text color for card-style rendering, as a CSS Color Level 3 numerical value: #rgb, #rrggbb, transparent, or lowercase rgb(), rgba(), hsl() or hsla() with comma-separated values. Without it, wallets use their own.",
                      "type": "string",
                      "pattern": "^(?:#(?:[0-9a-fA-F]{3}){1,2}|rgb\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *\\)|rgb\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|rgba\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|rgba\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|hsl\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|hsla\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|transparent)$"
                    },
                    "background_image": {
                      "description": "Optional background image.",
                      "type": "object",
                      "properties": {
                        "uri": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Image URI."
                        }
                      },
                      "required": [
                        "uri"
                      ],
                      "additionalProperties": false
                    },
                    "logo": {
                      "description": "Optional logo image.",
                      "type": "object",
                      "properties": {
                        "uri": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Image URI."
                        }
                      },
                      "required": [
                        "uri"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "required": [
                    "locale",
                    "name"
                  ],
                  "additionalProperties": false
                },
                "description": "Display metadata shown by wallets, one entry per locale."
              },
              "scope": {
                "description": "Optional OAuth scope associated with this credential type.",
                "type": "string"
              },
              "docType": {
                "description": "Optional mDoc document type.",
                "type": "string"
              },
              "keyAttestationsRequired": {
                "description": "Optional key attestation requirements.",
                "type": "object",
                "properties": {
                  "key_storage": {
                    "description": "Required key storage attestations.",
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "user_authentication": {
                    "description": "Required user authentication attestations.",
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  }
                },
                "additionalProperties": false
              },
              "proofTypesSupported": {
                "description": "Supported proof types for issuance requests.",
                "type": "array",
                "items": {
                  "type": "string",
                  "enum": [
                    "jwt",
                    "attestation"
                  ]
                }
              },
              "credentialReusePolicy": {
                "description": "Optional PID/EAA reuse policy published in credential metadata.",
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1
                  },
                  "options": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "details": {
                          "minItems": 1,
                          "type": "array",
                          "items": {
                            "type": "string",
                            "enum": [
                              "once_only",
                              "limited_time",
                              "limited-time",
                              "rotating-batch",
                              "per-relying-party"
                            ]
                          }
                        },
                        "batch_size": {
                          "type": "integer",
                          "minimum": 2,
                          "maximum": 9007199254740991
                        },
                        "reissue_trigger_unused": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 9007199254740991
                        },
                        "reissue_trigger_lifetime_left": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 9007199254740991
                        }
                      },
                      "required": [
                        "details"
                      ],
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "id"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "format",
              "display"
            ],
            "additionalProperties": false,
            "description": "Issuer metadata-facing credential configuration."
          },
          "fields": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/CredentialConfigCreate/$defs/__schema0"
            },
            "description": "Claim field definitions for credential issuance."
          },
          "attributeProviderId": {
            "description": "Optional attribute provider id used to resolve claim values.",
            "type": [
              "string",
              "null"
            ]
          },
          "webhookEndpointId": {
            "description": "Receives the wallet unit revocation webhook (revokeWithWalletUnit). Not used for notifications: they go to the webhook endpoint of the offer.",
            "type": [
              "string",
              "null"
            ]
          },
          "vct": {
            "description": "Optional VCT value or structured VCT metadata.",
            "anyOf": [
              {
                "type": "string"
              },
              {
                "type": "object",
                "properties": {
                  "vct": {
                    "description": "VCT identifier.",
                    "type": "string"
                  },
                  "name": {
                    "description": "Human-readable VCT name.",
                    "type": "string"
                  },
                  "description": {
                    "description": "Optional VCT description.",
                    "type": "string"
                  },
                  "extends": {
                    "description": "Optional base VCT reference.",
                    "type": "string"
                  },
                  "extends#integrity": {
                    "description": "Integrity hash for the extends reference.",
                    "type": "string"
                  },
                  "schema_uri": {
                    "description": "Optional schema URI for the VCT.",
                    "type": "string"
                  },
                  "schema_uri#integrity": {
                    "description": "Integrity hash for schema_uri.",
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "keyBinding": {
            "description": "Enable key binding requirements.",
            "type": "boolean"
          },
          "keyChainId": {
            "description": "Optional key chain id used for credential signing.",
            "type": "string",
            "minLength": 1
          },
          "statusManagement": {
            "description": "Enable status management for issued credentials.",
            "type": "boolean"
          },
          "activeCredentials": {
            "description": "Optional issuer-side policy limiting simultaneously active credentials per subject. Requires statusManagement.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "enabled": {
                    "type": "boolean",
                    "description": "Ensure a subject has at most one active credential of this configuration."
                  },
                  "tracking": {
                    "description": "How the subject's active credential set is tracked. Only 'internal' (pseudonymous, issuer-side) is currently supported.",
                    "type": "string",
                    "enum": [
                      "internal"
                    ]
                  }
                },
                "required": [
                  "enabled"
                ],
                "additionalProperties": false,
                "description": "Issuer-side policy limiting the number of simultaneously active credentials per subject."
              },
              {
                "type": "null"
              }
            ]
          },
          "revokeWithWalletUnit": {
            "description": "Revoke issued credentials when the wallet unit attestation (the key attestation of the proof) they were bound to is revoked. Requires statusManagement and config.keyAttestationsRequired.",
            "type": "boolean"
          },
          "iaeActions": {
            "description": "Interactive authorization steps (a presentation or a web flow) that the wallet completes, in order, before the credential is issued.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "oneOf": [
                    {
                      "type": "object",
                      "properties": {
                        "type": {
                          "type": "string",
                          "const": "openid4vp_presentation",
                          "description": "Trigger an OpenID4VP presentation action."
                        },
                        "label": {
                          "description": "Optional UI label for the action.",
                          "type": "string"
                        },
                        "presentationConfigId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Presentation configuration id to execute."
                        }
                      },
                      "required": [
                        "type",
                        "presentationConfigId"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "type": {
                          "type": "string",
                          "const": "redirect_to_web",
                          "description": "Trigger a redirect-to-web action."
                        },
                        "label": {
                          "description": "Optional UI label for the action.",
                          "type": "string"
                        },
                        "url": {
                          "type": "string",
                          "format": "uri",
                          "description": "Destination URL for the redirect action."
                        },
                        "callbackUrl": {
                          "description": "Optional callback URL after redirect completion.",
                          "type": "string",
                          "format": "uri"
                        },
                        "description": {
                          "description": "Optional action description.",
                          "type": "string"
                        }
                      },
                      "required": [
                        "type",
                        "url"
                      ],
                      "additionalProperties": false
                    }
                  ],
                  "description": "In-app experience action definitions."
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "sdJwtTrustFormat": {
            "description": "Trust format used for SD-JWT verification metadata.",
            "anyOf": [
              {
                "type": "string",
                "enum": [
                  "x5c",
                  "federation"
                ]
              },
              {
                "type": "null"
              }
            ]
          },
          "lifeTime": {
            "description": "Credential lifetime in seconds.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "schemaMeta": {
            "description": "Optional schema metadata and trust bindings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "id": {
                    "description": "Optional schema metadata identifier.",
                    "type": "string"
                  },
                  "name": {
                    "description": "Optional schema metadata name.",
                    "type": "string"
                  },
                  "version": {
                    "type": "string",
                    "description": "Schema metadata version."
                  },
                  "rulebookURI": {
                    "description": "Optional rulebook URI reference.",
                    "type": "string"
                  },
                  "attestationLoS": {
                    "type": "string",
                    "enum": [
                      "iso_18045_high",
                      "iso_18045_moderate",
                      "iso_18045_enhanced-basic",
                      "iso_18045_basic"
                    ],
                    "description": "Assurance level for attestation requirements."
                  },
                  "bindingType": {
                    "type": "string",
                    "enum": [
                      "claim",
                      "key",
                      "biometric",
                      "none"
                    ],
                    "description": "Subject binding type."
                  },
                  "schemaURIs": {
                    "description": "Optional schema URI entries.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "credentialConfigId": {
                          "description": "Optional credential configuration id this schema URI applies to.",
                          "type": "string"
                        },
                        "format": {
                          "description": "Optional credential format for this schema URI.",
                          "type": "string"
                        },
                        "uri": {
                          "description": "Schema URI reference.",
                          "type": "string"
                        },
                        "meta": {
                          "description": "Optional metadata attached to the schema URI.",
                          "type": "object",
                          "propertyNames": {
                            "type": "string"
                          },
                          "additionalProperties": {}
                        }
                      },
                      "additionalProperties": false
                    }
                  },
                  "trustedAuthorities": {
                    "description": "Optional trusted authority entries.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "trustListId": {
                          "description": "Optional trust list id.",
                          "type": "string"
                        },
                        "frameworkType": {
                          "description": "Trust framework type. `x509` takes a root certificate in `value` and no `verificationMethod`.",
                          "type": "string",
                          "enum": [
                            "aki",
                            "etsi_tl",
                            "openid_federation",
                            "x509"
                          ]
                        },
                        "value": {
                          "description": "Framework-specific authority value, for example the trust list URL for `etsi_tl` or the root certificate (base64 DER or PEM) for `x509`.",
                          "type": "string"
                        },
                        "verificationMethod": {
                          "description": "Verification method descriptor.",
                          "anyOf": [
                            {
                              "type": "object",
                              "propertyNames": {
                                "type": "string"
                              },
                              "additionalProperties": {}
                            },
                            {
                              "type": "string"
                            }
                          ]
                        }
                      },
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "version",
                  "attestationLoS",
                  "bindingType"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "embeddedDisclosurePolicy": {
            "description": "Optional embedded disclosure policy.",
            "anyOf": [
              {
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "attestationBased",
                        "description": "Attestation-based policy discriminator."
                      },
                      "values": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "properties": {
                            "claims": {
                              "description": "Claims constraints considered by policy evaluation.",
                              "type": "array",
                              "items": {}
                            },
                            "credentials": {
                              "type": "array",
                              "items": {},
                              "description": "Credential constraints considered by policy evaluation."
                            },
                            "credential_sets": {
                              "description": "Optional credential set constraints.",
                              "type": "array",
                              "items": {}
                            }
                          },
                          "required": [
                            "credentials"
                          ],
                          "additionalProperties": false
                        },
                        "description": "Attestation requirements used for policy enforcement."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "none",
                        "description": "No disclosure policy enforcement."
                      }
                    },
                    "required": [
                      "policy"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "allowList",
                        "description": "Allow-list based policy discriminator."
                      },
                      "values": {
                        "type": "array",
                        "items": {
                          "type": "string"
                        },
                        "description": "Allowed values for policy checks."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "rootOfTrust",
                        "description": "Root-of-trust policy discriminator."
                      },
                      "values": {
                        "type": "string",
                        "description": "Root-of-trust identifier or reference."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "Embedded disclosure policy configuration."
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "id",
          "config",
          "fields"
        ],
        "additionalProperties": false,
        "description": "Payload for creating credential issuance configuration.",
        "$defs": {
          "__schema0": {
            "type": "object",
            "properties": {
              "path": {
                "type": "array",
                "items": {
                  "type": [
                    "string",
                    "number",
                    "null"
                  ]
                },
                "description": "Path to this claim inside the credential payload."
              },
              "type": {
                "type": "string",
                "enum": [
                  "string",
                  "number",
                  "integer",
                  "boolean",
                  "object",
                  "array"
                ],
                "description": "Data type of the claim value."
              },
              "format": {
                "description": "JSON Schema format of a \"string\" claim: \"date\" for an RFC 3339 full-date (YYYY-MM-DD), \"date-time\" for an RFC 3339 date-time. Claims that do not match are refused at issuance. mDOC credentials encode the claim as full-date (CBOR tag 1004, RFC 8943) or tdate (CBOR tag 0, in UTC with whole seconds); SD-JWT VC credentials issue the string unchanged. Only allowed with type \"string\".",
                "type": "string",
                "enum": [
                  "date",
                  "date-time"
                ]
              },
              "defaultValue": {
                "description": "Optional default value for this field."
              },
              "mandatory": {
                "description": "Whether the field is required at issuance time.",
                "type": "boolean"
              },
              "disclosable": {
                "description": "Whether the claim is selectively disclosable.",
                "type": "boolean"
              },
              "namespace": {
                "description": "Optional namespace for claim grouping.",
                "type": "string"
              },
              "display": {
                "description": "Localized display metadata for this field.",
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "locale": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Locale tag for the display entry."
                    },
                    "name": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Human-readable field name."
                    },
                    "description": {
                      "description": "Optional field description for this locale.",
                      "type": "string"
                    }
                  },
                  "required": [
                    "locale",
                    "name"
                  ],
                  "additionalProperties": false
                }
              },
              "constraints": {
                "description": "Optional JSON Schema 2020-12 validation keywords for the claim value. Only the JSON Schema keywords listed under Constraints in the claims documentation are accepted (validation keywords such as pattern, minLength or enum, subschemas such as items or properties, and annotations); other keys, such as $ref or format (use the field's format instead), are refused.",
                "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
              },
              "children": {
                "description": "Nested child claim definitions for object or array fields.",
                "type": "array",
                "items": {
                  "$ref": "#/$defs/CredentialConfigCreate/$defs/__schema0"
                }
              }
            },
            "required": [
              "path",
              "type"
            ],
            "additionalProperties": false
          },
          "ClaimConstraints": {
            "type": "object",
            "properties": {
              "type": {},
              "enum": {},
              "const": {},
              "multipleOf": {},
              "maximum": {},
              "exclusiveMaximum": {},
              "minimum": {},
              "exclusiveMinimum": {},
              "maxLength": {},
              "minLength": {},
              "pattern": {},
              "maxItems": {},
              "minItems": {},
              "uniqueItems": {},
              "maxContains": {},
              "minContains": {},
              "maxProperties": {},
              "minProperties": {},
              "required": {},
              "dependentRequired": {},
              "title": {},
              "description": {},
              "default": {},
              "examples": {},
              "deprecated": {},
              "readOnly": {},
              "writeOnly": {},
              "$comment": {},
              "items": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "contains": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "additionalProperties": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "propertyNames": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "not": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "if": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "then": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "else": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "unevaluatedItems": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "unevaluatedProperties": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "prefixItems": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "allOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "anyOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "oneOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "properties": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "patternProperties": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "dependentSchemas": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              }
            },
            "additionalProperties": false
          }
        },
        "title": "CredentialConfigCreate"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v5/IssuanceConfigFile.schema.json",
    "title": "IssuanceConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v5/IssuanceConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "$ref": "#/$defs/IssuanceConfig"
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "IssuanceConfig": {
        "type": "object",
        "properties": {
          "batchSize": {
            "description": "Optional issuance batch size.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "dPopRequired": {
            "description": "Require DPoP proofs for issuance endpoints.",
            "type": "boolean"
          },
          "walletAttestationRequired": {
            "description": "Default wallet attestation requirement for managed authorization servers.",
            "type": "boolean"
          },
          "walletProviderTrustLists": {
            "description": "Shared wallet provider trust lists for key attestations and default authorization server wallet authentication.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "trustListId": {
                  "type": "string",
                  "minLength": 1
                },
                "url": {
                  "description": "URL of the wallet provider trust list.",
                  "type": "string",
                  "format": "uri"
                },
                "verifierKey": {
                  "description": "Optional verifier key material used for trust list verification.",
                  "type": "object",
                  "propertyNames": {
                    "type": "string"
                  },
                  "additionalProperties": {}
                },
                "verifierKeyPem": {
                  "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                  "type": "string",
                  "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                },
                "verifierX509Der": {
                  "description": "Optional verifier certificate in DER/base64 form.",
                  "type": "string"
                }
              },
              "additionalProperties": false
            }
          },
          "walletAttestationStatusCheckMode": {
            "description": "Default status check mode for wallet attestations at managed authorization servers: strict, best_effort (default) or disabled.",
            "anyOf": [
              {
                "type": "string",
                "enum": [
                  "strict",
                  "best_effort",
                  "disabled"
                ]
              },
              {
                "type": "null"
              }
            ]
          },
          "signingKeyId": {
            "description": "Default signing key chain id for credential issuance.",
            "type": "string",
            "minLength": 1
          },
          "authorizationServers": {
            "minItems": 1,
            "type": "array",
            "items": {
              "oneOf": [
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "external",
                      "description": "Use an externally managed authorization server."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "issuer": {
                      "type": "string",
                      "format": "uri",
                      "description": "Issuer URL for the external authorization server."
                    },
                    "sessionBinding": {
                      "description": "Explicit mapping from an external access-token claim to an existing issuance session.",
                      "type": "object",
                      "properties": {
                        "method": {
                          "type": "string",
                          "const": "access_token_claim",
                          "description": "Read the correlation value from a configured access-token claim."
                        },
                        "claim": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Claim name that contains the issuance-session correlation value."
                        }
                      },
                      "required": [
                        "method",
                        "claim"
                      ],
                      "additionalProperties": false
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "issuer"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "oid4vp",
                      "description": "Use OID4VP-based authorization server chaining."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "presentationConfigId": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Presentation configuration id used during authorization."
                    },
                    "immediateWalletRedirect": {
                      "description": "Redirect wallets immediately after authorization response creation.",
                      "type": "boolean"
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "walletAttestationStatusCheckMode": {
                      "description": "Status check mode for wallet attestations at this authorization server. Omit to inherit the issuance default.",
                      "type": "string",
                      "enum": [
                        "strict",
                        "best_effort",
                        "disabled"
                      ]
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "presentationConfigId"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "chained",
                      "description": "Use upstream OIDC as authorization source."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "upstream": {
                      "type": "object",
                      "properties": {
                        "issuer": {
                          "type": "string",
                          "format": "uri",
                          "description": "Upstream OIDC issuer URL."
                        },
                        "clientId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Client id for upstream OIDC authentication."
                        },
                        "clientSecret": {
                          "description": "Optional client secret for upstream OIDC authentication.",
                          "type": "string",
                          "minLength": 1
                        },
                        "scopes": {
                          "description": "Optional scopes requested from the upstream issuer.",
                          "type": "array",
                          "items": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "required": [
                        "issuer",
                        "clientId"
                      ],
                      "additionalProperties": false,
                      "description": "Upstream OIDC connection settings."
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "walletAttestationStatusCheckMode": {
                      "description": "Status check mode for wallet attestations at this authorization server. Omit to inherit the issuance default.",
                      "type": "string",
                      "enum": [
                        "strict",
                        "best_effort",
                        "disabled"
                      ]
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "upstream"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "built-in",
                      "description": "Use EUDIPLO built-in authorization server."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "Optional key chain id used to sign issued tokens.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "walletAttestationStatusCheckMode": {
                      "description": "Status check mode for wallet attestations at this authorization server. Omit to inherit the issuance default.",
                      "type": "string",
                      "enum": [
                        "strict",
                        "best_effort",
                        "disabled"
                      ]
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id"
                  ],
                  "additionalProperties": false
                }
              ],
              "description": "Supported authorization server configurations."
            },
            "description": "Configured authorization server entries."
          },
          "federation": {
            "description": "Optional OpenID Federation settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "role": {
                    "description": "Federation role for this issuer.",
                    "type": "string",
                    "enum": [
                      "trust_anchor",
                      "intermediate",
                      "leaf"
                    ]
                  },
                  "mode": {
                    "description": "Federation operation mode.",
                    "type": "string",
                    "enum": [
                      "federation-only",
                      "hybrid"
                    ]
                  },
                  "entityId": {
                    "description": "Entity Identifier of the tenant's federation entity, usually {PUBLIC_URL}/issuers/{tenantId}: an https URL with a host and without query or fragment (OpenID Federation 1.0 Section 1.2). http is accepted only when OUTBOUND_URL_ALLOW_HTTP is true.",
                    "type": "string",
                    "pattern": "^(https?:\\/\\/[^\\s?#]+)?$"
                  },
                  "enforceSigningPolicy": {
                    "description": "Enforce strict signing policy checks.",
                    "type": "boolean"
                  },
                  "cacheTtlSeconds": {
                    "description": "Cache time-to-live for federation metadata in seconds.",
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 9007199254740991
                  },
                  "trustAnchors": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "entityId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Federation trust anchor entity id."
                        },
                        "entityConfigurationUri": {
                          "type": "string",
                          "format": "uri",
                          "description": "Entity configuration URI for the trust anchor."
                        }
                      },
                      "required": [
                        "entityId",
                        "entityConfigurationUri"
                      ],
                      "additionalProperties": false
                    },
                    "description": "Federation trust anchors."
                  },
                  "entityTypes": {
                    "description": "Roles the entity configuration publishes metadata for. Defaults to openid_credential_issuer.",
                    "minItems": 1,
                    "type": "array",
                    "items": {
                      "type": "string",
                      "enum": [
                        "openid_credential_issuer",
                        "openid_credential_verifier"
                      ]
                    }
                  },
                  "authorityHints": {
                    "description": "authority_hints of the entity configuration: the superiors that issue a subordinate statement about this entity. Defaults to the trust anchor entity ids.",
                    "type": "array",
                    "items": {
                      "type": "string",
                      "format": "uri"
                    }
                  },
                  "entityKeyChainId": {
                    "description": "Key chain with usage type 'federation' that signs the entity configuration. Without it, a federation key chain of the tenant is used; set it when the tenant has several.",
                    "type": "string",
                    "minLength": 1
                  },
                  "entityConfigurationLifetimeSeconds": {
                    "description": "Lifetime (exp - iat) of the entity configuration in seconds. Defaults to 86400.",
                    "type": "integer",
                    "minimum": 60,
                    "maximum": 31536000
                  },
                  "trustMarks": {
                    "description": "Trust mark JWTs issued to this entity, published in the entity configuration.",
                    "type": "array",
                    "items": {
                      "type": "string",
                      "minLength": 1
                    }
                  },
                  "entityMetadata": {
                    "description": "Informational federation_entity metadata of the entity configuration.",
                    "type": "object",
                    "properties": {
                      "organization_name": {
                        "type": "string",
                        "minLength": 1
                      },
                      "contacts": {
                        "minItems": 1,
                        "type": "array",
                        "items": {
                          "type": "string",
                          "minLength": 1
                        }
                      },
                      "logo_uri": {
                        "type": "string",
                        "format": "uri"
                      },
                      "policy_uri": {
                        "type": "string",
                        "format": "uri"
                      },
                      "homepage_uri": {
                        "type": "string",
                        "format": "uri"
                      }
                    },
                    "additionalProperties": false
                  },
                  "includeTrustChain": {
                    "description": "Add the trust chain of this entity as trust_chain header to federation SD-JWT VCs and OID4VP request objects.",
                    "type": "boolean"
                  }
                },
                "required": [
                  "trustAnchors"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "registrationCertificate": {
            "description": "Optional registration certificate settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "enabled": {
                    "description": "Enable issuer registration certificate support.",
                    "type": "boolean"
                  },
                  "mode": {
                    "description": "How registration certificate data is provided.",
                    "type": "string",
                    "enum": [
                      "import",
                      "generate"
                    ]
                  },
                  "jwt": {
                    "description": "Optional registration certificate JWT when using import mode.",
                    "type": "string"
                  },
                  "privacyPolicy": {
                    "description": "Optional privacy policy URI.",
                    "type": "string"
                  },
                  "supportUri": {
                    "description": "Optional support URI.",
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "display": {
            "description": "Localized issuer metadata shown to wallets.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "name": {
                  "description": "Issuer display name.",
                  "type": "string"
                },
                "locale": {
                  "description": "Locale tag for this display entry.",
                  "type": "string"
                },
                "logo": {
                  "description": "Optional issuer logo metadata.",
                  "type": "object",
                  "properties": {
                    "uri": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Logo URI."
                    },
                    "alt_text": {
                      "description": "Optional localized alternative text.",
                      "type": "string"
                    }
                  },
                  "required": [
                    "uri"
                  ],
                  "additionalProperties": {}
                }
              },
              "additionalProperties": {}
            }
          },
          "notificationEndpointEnabled": {
            "description": "Whether the OID4VCI notification endpoint is exposed for this issuance configuration.",
            "type": "boolean"
          },
          "credentialResponseEncryption": {
            "description": "Enable encrypted credential responses.",
            "type": "boolean"
          },
          "credentialRequestEncryption": {
            "description": "Require encrypted credential requests.",
            "type": "boolean"
          },
          "txCodeMaxAttempts": {
            "description": "Maximum verification attempts for transaction codes. Null resets to defaults.",
            "anyOf": [
              {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          },
          "offerLifetimeSeconds": {
            "description": "Default lifetime of credential offers in seconds. Can be overridden per offer request. Null or unset: offers do not expire.",
            "anyOf": [
              {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "authorizationServers"
        ],
        "additionalProperties": false,
        "title": "IssuanceConfig"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v5/PresentationConfigFile.schema.json",
    "title": "PresentationConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v5/PresentationConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/PresentationConfigCreateDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "PresentationConfigCreateDto": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Presentation configuration identifier."
          },
          "description": {
            "description": "Optional presentation configuration description.",
            "type": [
              "string",
              "null"
            ]
          },
          "lifeTime": {
            "description": "Presentation request lifetime in seconds.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "skewSeconds": {
            "description": "Clock skew tolerance in seconds.",
            "type": "integer",
            "minimum": 0,
            "maximum": 9007199254740991
          },
          "statusCheckMode": {
            "description": "Revocation/status check mode.",
            "type": "string",
            "enum": [
              "strict",
              "best_effort",
              "disabled"
            ]
          },
          "dcql_query": {
            "type": "object",
            "properties": {
              "credentials": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "oneOf": [
                    {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "minLength": 1,
                          "pattern": "^[A-Za-z0-9_-]+$",
                          "description": "Credential query identifier."
                        },
                        "multiple": {
                          "description": "Allow multiple matching credentials.",
                          "type": "boolean"
                        },
                        "claim_sets": {
                          "description": "Optional claim set constraints.",
                          "type": "array",
                          "items": {
                            "type": "array",
                            "items": {
                              "type": "string"
                            }
                          }
                        },
                        "trusted_authorities": {
                          "description": "Optional trusted authority constraints.",
                          "type": "array",
                          "items": {
                            "oneOf": [
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "etsi_tl",
                                    "description": "Trusted authority type discriminator for ETSI trust lists."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "anyOf": [
                                        {
                                          "type": "object",
                                          "properties": {
                                            "format": {
                                              "description": "Format of the list: a List of Trusted Entities (ETSI TS 119 602) as JWT. Default.",
                                              "type": "string",
                                              "const": "lote"
                                            },
                                            "trustListId": {
                                              "description": "Optional trust list id reference.",
                                              "type": "string"
                                            },
                                            "url": {
                                              "description": "Optional trust list URL reference.",
                                              "anyOf": [
                                                {
                                                  "type": "string",
                                                  "format": "uri"
                                                },
                                                {
                                                  "type": "string",
                                                  "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                                }
                                              ]
                                            },
                                            "verifierKey": {
                                              "description": "Optional verifier key material.",
                                              "type": "object",
                                              "propertyNames": {
                                                "type": "string"
                                              },
                                              "additionalProperties": {}
                                            },
                                            "verifierX509Der": {
                                              "description": "Optional verifier certificate in DER/base64 form.",
                                              "type": "string"
                                            }
                                          },
                                          "additionalProperties": false
                                        },
                                        {
                                          "type": "object",
                                          "properties": {
                                            "format": {
                                              "type": "string",
                                              "const": "trusted-list",
                                              "description": "Format of the list: an ETSI TS 119 612 Trusted List or list of trusted lists as XML."
                                            },
                                            "url": {
                                              "anyOf": [
                                                {
                                                  "type": "string",
                                                  "format": "uri"
                                                },
                                                {
                                                  "type": "string",
                                                  "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                                }
                                              ],
                                              "description": "URL of the Trusted List, or of a list of trusted lists (LOTL) whose national lists are followed."
                                            },
                                            "signingCertificates": {
                                              "minItems": 1,
                                              "type": "array",
                                              "items": {
                                                "type": "string",
                                                "minLength": 1,
                                                "pattern": "^[A-Za-z0-9+/\\s]+={0,2}$"
                                              },
                                              "description": "Base64 DER certificates one of which must have signed the list: for a list of trusted lists, the signing certificates its operator publishes; for a national list, its scheme operator certificates."
                                            },
                                            "schemeTerritories": {
                                              "description": "For a list of trusted lists: the SchemeTerritory values of the national lists to follow, such as DE. All when absent.",
                                              "minItems": 1,
                                              "type": "array",
                                              "items": {
                                                "type": "string",
                                                "minLength": 1
                                              }
                                            }
                                          },
                                          "required": [
                                            "format",
                                            "url",
                                            "signingCertificates"
                                          ],
                                          "additionalProperties": false
                                        }
                                      ],
                                      "description": "Reference to a trust list used for authority verification."
                                    },
                                    "description": "Trust list references for ETSI TL verification."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "openid_federation",
                                    "description": "Trusted authority type discriminator for OpenID Federation."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "string"
                                    },
                                    "description": "OpenID Federation authority identifiers."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              }
                            ]
                          }
                        },
                        "format": {
                          "type": "string",
                          "const": "dc+sd-jwt",
                          "description": "Credential format discriminator."
                        },
                        "meta": {
                          "type": "object",
                          "properties": {
                            "vct_values": {
                              "minItems": 1,
                              "type": "array",
                              "items": {
                                "type": "string"
                              },
                              "description": "Accepted VCT values."
                            }
                          },
                          "required": [
                            "vct_values"
                          ],
                          "additionalProperties": false
                        },
                        "claims": {
                          "description": "Optional claim-level constraints.",
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "id": {
                                "description": "Optional claim query id.",
                                "type": "string"
                              },
                              "path": {
                                "type": "array",
                                "items": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "description": "Path to the claim value in presented credentials."
                              },
                              "values": {
                                "description": "Optional allowed values for the claim. A disclosed value must equal one of them in type and value.",
                                "minItems": 1,
                                "type": "array",
                                "items": {
                                  "anyOf": [
                                    {
                                      "type": "string"
                                    },
                                    {
                                      "type": "integer",
                                      "minimum": -9007199254740991,
                                      "maximum": 9007199254740991
                                    },
                                    {
                                      "type": "boolean"
                                    }
                                  ]
                                }
                              }
                            },
                            "required": [
                              "path"
                            ],
                            "additionalProperties": false
                          }
                        }
                      },
                      "required": [
                        "id",
                        "format",
                        "meta"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "minLength": 1,
                          "pattern": "^[A-Za-z0-9_-]+$",
                          "description": "Credential query identifier."
                        },
                        "multiple": {
                          "description": "Allow multiple matching credentials.",
                          "type": "boolean"
                        },
                        "claim_sets": {
                          "description": "Optional claim set constraints.",
                          "type": "array",
                          "items": {
                            "type": "array",
                            "items": {
                              "type": "string"
                            }
                          }
                        },
                        "trusted_authorities": {
                          "description": "Optional trusted authority constraints.",
                          "type": "array",
                          "items": {
                            "oneOf": [
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "etsi_tl",
                                    "description": "Trusted authority type discriminator for ETSI trust lists."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "anyOf": [
                                        {
                                          "type": "object",
                                          "properties": {
                                            "format": {
                                              "description": "Format of the list: a List of Trusted Entities (ETSI TS 119 602) as JWT. Default.",
                                              "type": "string",
                                              "const": "lote"
                                            },
                                            "trustListId": {
                                              "description": "Optional trust list id reference.",
                                              "type": "string"
                                            },
                                            "url": {
                                              "description": "Optional trust list URL reference.",
                                              "anyOf": [
                                                {
                                                  "type": "string",
                                                  "format": "uri"
                                                },
                                                {
                                                  "type": "string",
                                                  "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                                }
                                              ]
                                            },
                                            "verifierKey": {
                                              "description": "Optional verifier key material.",
                                              "type": "object",
                                              "propertyNames": {
                                                "type": "string"
                                              },
                                              "additionalProperties": {}
                                            },
                                            "verifierX509Der": {
                                              "description": "Optional verifier certificate in DER/base64 form.",
                                              "type": "string"
                                            }
                                          },
                                          "additionalProperties": false
                                        },
                                        {
                                          "type": "object",
                                          "properties": {
                                            "format": {
                                              "type": "string",
                                              "const": "trusted-list",
                                              "description": "Format of the list: an ETSI TS 119 612 Trusted List or list of trusted lists as XML."
                                            },
                                            "url": {
                                              "anyOf": [
                                                {
                                                  "type": "string",
                                                  "format": "uri"
                                                },
                                                {
                                                  "type": "string",
                                                  "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                                }
                                              ],
                                              "description": "URL of the Trusted List, or of a list of trusted lists (LOTL) whose national lists are followed."
                                            },
                                            "signingCertificates": {
                                              "minItems": 1,
                                              "type": "array",
                                              "items": {
                                                "type": "string",
                                                "minLength": 1,
                                                "pattern": "^[A-Za-z0-9+/\\s]+={0,2}$"
                                              },
                                              "description": "Base64 DER certificates one of which must have signed the list: for a list of trusted lists, the signing certificates its operator publishes; for a national list, its scheme operator certificates."
                                            },
                                            "schemeTerritories": {
                                              "description": "For a list of trusted lists: the SchemeTerritory values of the national lists to follow, such as DE. All when absent.",
                                              "minItems": 1,
                                              "type": "array",
                                              "items": {
                                                "type": "string",
                                                "minLength": 1
                                              }
                                            }
                                          },
                                          "required": [
                                            "format",
                                            "url",
                                            "signingCertificates"
                                          ],
                                          "additionalProperties": false
                                        }
                                      ],
                                      "description": "Reference to a trust list used for authority verification."
                                    },
                                    "description": "Trust list references for ETSI TL verification."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "openid_federation",
                                    "description": "Trusted authority type discriminator for OpenID Federation."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "string"
                                    },
                                    "description": "OpenID Federation authority identifiers."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              }
                            ]
                          }
                        },
                        "format": {
                          "type": "string",
                          "const": "mso_mdoc",
                          "description": "Credential format discriminator."
                        },
                        "meta": {
                          "type": "object",
                          "properties": {
                            "doctype_value": {
                              "type": "string",
                              "minLength": 1,
                              "description": "Expected mDoc doctype value."
                            }
                          },
                          "required": [
                            "doctype_value"
                          ],
                          "additionalProperties": false
                        },
                        "claims": {
                          "description": "Optional mDoc claim-level constraints.",
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "id": {
                                "description": "Optional claim query id.",
                                "type": "string"
                              },
                              "path": {
                                "type": "array",
                                "items": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "description": "Path to the claim value in presented credentials."
                              },
                              "values": {
                                "description": "Optional allowed values for the claim. A disclosed value must equal one of them in type and value.",
                                "minItems": 1,
                                "type": "array",
                                "items": {
                                  "anyOf": [
                                    {
                                      "type": "string"
                                    },
                                    {
                                      "type": "integer",
                                      "minimum": -9007199254740991,
                                      "maximum": 9007199254740991
                                    },
                                    {
                                      "type": "boolean"
                                    }
                                  ]
                                }
                              },
                              "intent_to_retain": {
                                "description": "Whether relying party intends to retain the claim.",
                                "type": "boolean"
                              }
                            },
                            "required": [
                              "path"
                            ],
                            "additionalProperties": false
                          }
                        }
                      },
                      "required": [
                        "id",
                        "format",
                        "meta"
                      ],
                      "additionalProperties": false
                    }
                  ]
                },
                "description": "Credential queries requested by the verifier."
              },
              "credential_sets": {
                "description": "Optional higher-level credential set requirements.",
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "options": {
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "minItems": 1,
                        "type": "array",
                        "items": {
                          "type": "string"
                        }
                      },
                      "description": "Alternative credential query id combinations."
                    },
                    "required": {
                      "description": "Whether this credential set is mandatory.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "options"
                  ],
                  "additionalProperties": false
                }
              }
            },
            "required": [
              "credentials"
            ],
            "additionalProperties": false,
            "description": "DCQL query defining requested credentials and claims."
          },
          "transaction_data": {
            "description": "Optional transaction data descriptors.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "description": "Transaction data type identifier."
                    },
                    "credential_ids": {
                      "type": "array",
                      "items": {
                        "type": "string"
                      },
                      "description": "Credential query ids this transaction data applies to."
                    },
                    "payload": {
                      "description": "Transaction details. Required for TS12 SCA transaction data."
                    }
                  },
                  "required": [
                    "type",
                    "credential_ids"
                  ],
                  "additionalProperties": {}
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "registration_cert": {
            "description": "Registration certificate from a registrar, with the purpose and privacy policy it is requested with.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "jwt": {
                    "description": "Registration certificate JWT issued by a registrar. Attached to every request object as is; it must be valid and authorize every credential the DCQL query requests.",
                    "type": "string",
                    "minLength": 1
                  },
                  "purpose": {
                    "description": "Why the data is requested (GDPR purpose), one text per language. Used when a certificate is requested from a registrar.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "lang": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Language tag of the text, such as en or pt-BR. The EUDI Hub takes two-letter codes only."
                        },
                        "content": {
                          "type": "string",
                          "minLength": 1,
                          "description": "The purpose in that language."
                        }
                      },
                      "required": [
                        "lang",
                        "content"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "privacy_policy": {
                    "description": "URL of the privacy policy that applies to this request. Used when a certificate is requested from a registrar.",
                    "type": "string",
                    "minLength": 1
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "webhookEndpointId": {
            "description": "Optional webhook endpoint id for presentation callbacks.",
            "type": [
              "string",
              "null"
            ]
          },
          "attached": {
            "description": "Optional attachments included with presentation requests.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "format": {
                      "type": "string",
                      "description": "Attachment format identifier."
                    },
                    "data": {
                      "description": "Attachment payload."
                    },
                    "credential_ids": {
                      "description": "Optional credential query ids bound to this attachment.",
                      "type": "array",
                      "items": {
                        "type": "string"
                      }
                    }
                  },
                  "required": [
                    "format",
                    "data"
                  ],
                  "additionalProperties": false
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "redirectUri": {
            "description": "Optional redirect URI after presentation completion.",
            "type": [
              "string",
              "null"
            ]
          },
          "accessKeyChainId": {
            "description": "Optional key chain id for access token/auth operations.",
            "type": [
              "string",
              "null"
            ]
          },
          "allowedOrigins": {
            "description": "Origins (http(s)://host[:port]) of the web pages allowed to request this presentation over the Digital Credentials API. When set, dc-api and iso-18013-7 offers are refused for any other expected_origin, and an offer without expected_origin uses the only listed origin. Unset: any expected_origin is accepted. Not used for uri requests.",
            "anyOf": [
              {
                "maxItems": 100,
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^(?:https:\\/\\/(?:[a-z0-9.-]+|\\[[0-9a-f:.]+\\])(?::(?:[1-9]|[1-9][0-9]|[1-35-9][0-9]{2}|4[0-35-9][0-9]|44[0-24-9]|[1-9][0-9]{3,4}))?|http:\\/\\/(?:[a-z0-9.-]+|\\[[0-9a-f:.]+\\])(?::(?:[1-9]|[1-79][0-9]|8[1-9]|[1-9][0-9]{2,4}))?)$"
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "readerAuth": {
            "description": "Whether reader authentication is required for mDoc requests.",
            "type": [
              "boolean",
              "null"
            ]
          }
        },
        "required": [
          "id",
          "dcql_query"
        ],
        "additionalProperties": false,
        "title": "PresentationConfigCreateDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v5/TenantConfigFile.schema.json",
    "title": "TenantConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v5/TenantConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ]
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "type": "object",
        "properties": {
          "name": {
            "default": "EUDIPLO",
            "description": "Display name of the tenant.",
            "type": "string",
            "minLength": 1
          },
          "description": {
            "description": "Optional tenant description.",
            "type": "string",
            "minLength": 1
          },
          "sessionConfig": {
            "description": "Optional tenant-specific session storage configuration.",
            "type": "object",
            "properties": {
              "ttlSeconds": {
                "description": "Retention of session claims in seconds.",
                "type": "integer",
                "minimum": 60,
                "maximum": 3153600000
              },
              "cleanupMode": {
                "description": "Whether sessions are deleted once their retention ends ('full', except kept issuance records and sessions under legal hold) or only anonymized.",
                "type": "string",
                "enum": [
                  "full",
                  "anonymize"
                ]
              },
              "evidenceRetentionSeconds": {
                "description": "Retention in seconds of presented credentials and their verification results; unset follows the TTL.",
                "type": "integer",
                "minimum": 60,
                "maximum": 3153600000
              },
              "logRetentionSeconds": {
                "description": "Retention in seconds of session log entries, counted from each entry; unset keeps them until their session is deleted.",
                "type": "integer",
                "minimum": 60,
                "maximum": 3153600000
              },
              "keepIssuanceRecords": {
                "description": "Never delete issuance sessions whose credentials carry a status; the retention job only anonymizes them.",
                "type": "boolean"
              }
            },
            "additionalProperties": false
          },
          "statusListConfig": {
            "description": "Optional tenant-specific status list defaults.",
            "type": "object",
            "properties": {
              "capacity": {
                "description": "Default status list capacity.",
                "type": "integer",
                "minimum": 100,
                "maximum": 9007199254740991
              },
              "bits": {
                "description": "Bits-per-status setting (1, 2, 4, or 8).",
                "anyOf": [
                  {
                    "type": "number",
                    "const": 1
                  },
                  {
                    "type": "number",
                    "const": 2
                  },
                  {
                    "type": "number",
                    "const": 4
                  },
                  {
                    "type": "number",
                    "const": 8
                  }
                ]
              },
              "ttl": {
                "description": "JWT TTL for status list tokens in seconds.",
                "type": "integer",
                "minimum": 60,
                "maximum": 9007199254740991
              },
              "immediateUpdate": {
                "description": "Regenerate status list JWTs immediately after status updates.",
                "type": "boolean"
              },
              "enableAggregation": {
                "description": "Include aggregation_uri in generated status list JWTs.",
                "type": "boolean"
              }
            },
            "additionalProperties": false
          }
        },
        "required": [
          "name"
        ],
        "additionalProperties": false,
        "description": "Payload used when importing tenant metadata from config files."
      }
    },
    "required": [
      "$schema",
      "metadata",
      "spec"
    ],
    "additionalProperties": false
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v6/CredentialConfigFile.schema.json",
    "title": "CredentialConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v6/CredentialConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CredentialConfigCreate"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CredentialConfigCreate": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Credential configuration identifier."
          },
          "description": {
            "description": "Optional description for operators and tooling.",
            "type": [
              "string",
              "null"
            ]
          },
          "config": {
            "type": "object",
            "properties": {
              "format": {
                "type": "string",
                "enum": [
                  "mso_mdoc",
                  "dc+sd-jwt"
                ],
                "description": "Credential format emitted by this configuration."
              },
              "display": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "locale": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Language tag of this entry, for example en-US. Each locale may appear once."
                    },
                    "name": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Credential name shown by wallets."
                    },
                    "description": {
                      "description": "Optional description of the credential for this locale.",
                      "type": "string"
                    },
                    "background_color": {
                      "description": "Optional background color for card-style rendering, as a CSS Color Level 3 numerical value: #rgb, #rrggbb, transparent, or lowercase rgb(), rgba(), hsl() or hsla() with comma-separated values. Without it, wallets use their own.",
                      "type": "string",
                      "pattern": "^(?:#(?:[0-9a-fA-F]{3}){1,2}|rgb\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *\\)|rgb\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|rgba\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|rgba\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|hsl\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|hsla\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|transparent)$"
                    },
                    "text_color": {
                      "description": "Optional text color for card-style rendering, as a CSS Color Level 3 numerical value: #rgb, #rrggbb, transparent, or lowercase rgb(), rgba(), hsl() or hsla() with comma-separated values. Without it, wallets use their own.",
                      "type": "string",
                      "pattern": "^(?:#(?:[0-9a-fA-F]{3}){1,2}|rgb\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *\\)|rgb\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|rgba\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|rgba\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|hsl\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|hsla\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|transparent)$"
                    },
                    "background_image": {
                      "description": "Optional background image.",
                      "type": "object",
                      "properties": {
                        "uri": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Image URI."
                        }
                      },
                      "required": [
                        "uri"
                      ],
                      "additionalProperties": false
                    },
                    "logo": {
                      "description": "Optional logo image.",
                      "type": "object",
                      "properties": {
                        "uri": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Image URI."
                        }
                      },
                      "required": [
                        "uri"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "required": [
                    "locale",
                    "name"
                  ],
                  "additionalProperties": false
                },
                "description": "Display metadata shown by wallets, one entry per locale."
              },
              "scope": {
                "description": "Optional OAuth scope associated with this credential type.",
                "type": "string"
              },
              "docType": {
                "description": "Optional mDoc document type.",
                "type": "string"
              },
              "keyAttestationsRequired": {
                "description": "Optional key attestation requirements.",
                "type": "object",
                "properties": {
                  "key_storage": {
                    "description": "Required key storage attestations.",
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "user_authentication": {
                    "description": "Required user authentication attestations.",
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  }
                },
                "additionalProperties": false
              },
              "proofTypesSupported": {
                "description": "Supported proof types for issuance requests.",
                "type": "array",
                "items": {
                  "type": "string",
                  "enum": [
                    "jwt",
                    "attestation"
                  ]
                }
              },
              "credentialReusePolicy": {
                "description": "Optional PID/EAA reuse policy published in credential metadata.",
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1
                  },
                  "options": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "details": {
                          "minItems": 1,
                          "type": "array",
                          "items": {
                            "type": "string",
                            "enum": [
                              "once_only",
                              "limited_time",
                              "limited-time",
                              "rotating-batch",
                              "per-relying-party"
                            ]
                          }
                        },
                        "batch_size": {
                          "type": "integer",
                          "minimum": 2,
                          "maximum": 9007199254740991
                        },
                        "reissue_trigger_unused": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 9007199254740991
                        },
                        "reissue_trigger_lifetime_left": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 9007199254740991
                        }
                      },
                      "required": [
                        "details"
                      ],
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "id"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "format",
              "display"
            ],
            "additionalProperties": false,
            "description": "Issuer metadata-facing credential configuration."
          },
          "fields": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/CredentialConfigCreate/$defs/__schema0"
            },
            "description": "Claim field definitions for credential issuance."
          },
          "attributeProviderId": {
            "description": "Optional attribute provider id used to resolve claim values.",
            "type": [
              "string",
              "null"
            ]
          },
          "webhookEndpointId": {
            "description": "Receives the wallet unit revocation webhook (revokeWithWalletUnit). Not used for notifications: they go to the webhook endpoint of the offer.",
            "type": [
              "string",
              "null"
            ]
          },
          "policyId": {
            "description": "Optional issuance policy (ID) whose rules this configuration must meet; a configuration that contradicts it is rejected. Every credential issued under it carries the policy OID as `credential_policy_oid`, and the session records the policy ID and version.",
            "anyOf": [
              {
                "type": "string",
                "minLength": 1,
                "maxLength": 255,
                "pattern": "^[A-Za-z0-9._-]+$"
              },
              {
                "type": "null"
              }
            ]
          },
          "vct": {
            "description": "Optional VCT value or structured VCT metadata.",
            "anyOf": [
              {
                "type": "string"
              },
              {
                "type": "object",
                "properties": {
                  "vct": {
                    "description": "VCT identifier.",
                    "type": "string"
                  },
                  "name": {
                    "description": "Human-readable VCT name.",
                    "type": "string"
                  },
                  "description": {
                    "description": "Optional VCT description.",
                    "type": "string"
                  },
                  "extends": {
                    "description": "Optional base VCT reference.",
                    "type": "string"
                  },
                  "extends#integrity": {
                    "description": "Integrity hash for the extends reference.",
                    "type": "string"
                  },
                  "schema_uri": {
                    "description": "Optional schema URI for the VCT.",
                    "type": "string"
                  },
                  "schema_uri#integrity": {
                    "description": "Integrity hash for schema_uri.",
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "keyBinding": {
            "description": "Enable key binding requirements.",
            "type": "boolean"
          },
          "keyChainId": {
            "description": "Optional key chain id used for credential signing.",
            "type": "string",
            "minLength": 1
          },
          "statusManagement": {
            "description": "Enable status management for issued credentials.",
            "type": "boolean"
          },
          "activeCredentials": {
            "description": "Optional issuer-side policy limiting simultaneously active credentials per subject. Requires statusManagement.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "enabled": {
                    "type": "boolean",
                    "description": "Ensure a subject has at most one active credential of this configuration."
                  },
                  "tracking": {
                    "description": "How the subject's active credential set is tracked. Only 'internal' (pseudonymous, issuer-side) is currently supported.",
                    "type": "string",
                    "enum": [
                      "internal"
                    ]
                  }
                },
                "required": [
                  "enabled"
                ],
                "additionalProperties": false,
                "description": "Issuer-side policy limiting the number of simultaneously active credentials per subject."
              },
              {
                "type": "null"
              }
            ]
          },
          "revokeWithWalletUnit": {
            "description": "Revoke issued credentials when the wallet unit attestation (the key attestation of the proof) they were bound to is revoked. Requires statusManagement and config.keyAttestationsRequired.",
            "type": "boolean"
          },
          "iaeActions": {
            "description": "Interactive authorization steps (a presentation or a web flow) that the wallet completes, in order, before the credential is issued.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "oneOf": [
                    {
                      "type": "object",
                      "properties": {
                        "type": {
                          "type": "string",
                          "const": "openid4vp_presentation",
                          "description": "Trigger an OpenID4VP presentation action."
                        },
                        "label": {
                          "description": "Optional UI label for the action.",
                          "type": "string"
                        },
                        "presentationConfigId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Presentation configuration id to execute."
                        }
                      },
                      "required": [
                        "type",
                        "presentationConfigId"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "type": {
                          "type": "string",
                          "const": "redirect_to_web",
                          "description": "Trigger a redirect-to-web action."
                        },
                        "label": {
                          "description": "Optional UI label for the action.",
                          "type": "string"
                        },
                        "url": {
                          "type": "string",
                          "format": "uri",
                          "description": "Destination URL for the redirect action."
                        },
                        "callbackUrl": {
                          "description": "Optional callback URL after redirect completion.",
                          "type": "string",
                          "format": "uri"
                        },
                        "description": {
                          "description": "Optional action description.",
                          "type": "string"
                        }
                      },
                      "required": [
                        "type",
                        "url"
                      ],
                      "additionalProperties": false
                    }
                  ],
                  "description": "In-app experience action definitions."
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "sdJwtTrustFormat": {
            "description": "Trust format used for SD-JWT verification metadata.",
            "anyOf": [
              {
                "type": "string",
                "enum": [
                  "x5c",
                  "federation"
                ]
              },
              {
                "type": "null"
              }
            ]
          },
          "lifeTime": {
            "description": "Credential lifetime in seconds.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "schemaMeta": {
            "description": "Optional schema metadata and trust bindings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "id": {
                    "description": "Optional schema metadata identifier.",
                    "type": "string"
                  },
                  "name": {
                    "description": "Optional schema metadata name.",
                    "type": "string"
                  },
                  "version": {
                    "type": "string",
                    "description": "Schema metadata version."
                  },
                  "rulebookURI": {
                    "description": "Optional rulebook URI reference.",
                    "type": "string"
                  },
                  "attestationLoS": {
                    "type": "string",
                    "enum": [
                      "iso_18045_high",
                      "iso_18045_moderate",
                      "iso_18045_enhanced-basic",
                      "iso_18045_basic"
                    ],
                    "description": "Assurance level for attestation requirements."
                  },
                  "bindingType": {
                    "type": "string",
                    "enum": [
                      "claim",
                      "key",
                      "biometric",
                      "none"
                    ],
                    "description": "Subject binding type."
                  },
                  "schemaURIs": {
                    "description": "Optional schema URI entries.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "credentialConfigId": {
                          "description": "Optional credential configuration id this schema URI applies to.",
                          "type": "string"
                        },
                        "format": {
                          "description": "Optional credential format for this schema URI.",
                          "type": "string"
                        },
                        "uri": {
                          "description": "Schema URI reference.",
                          "type": "string"
                        },
                        "meta": {
                          "description": "Optional metadata attached to the schema URI.",
                          "type": "object",
                          "propertyNames": {
                            "type": "string"
                          },
                          "additionalProperties": {}
                        }
                      },
                      "additionalProperties": false
                    }
                  },
                  "trustedAuthorities": {
                    "description": "Optional trusted authority entries.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "trustListId": {
                          "description": "Optional trust list id.",
                          "type": "string"
                        },
                        "frameworkType": {
                          "description": "Trust framework type. `x509` takes a root certificate in `value` and no `verificationMethod`.",
                          "type": "string",
                          "enum": [
                            "aki",
                            "etsi_tl",
                            "openid_federation",
                            "x509"
                          ]
                        },
                        "value": {
                          "description": "Framework-specific authority value, for example the trust list URL for `etsi_tl` or the root certificate (base64 DER or PEM) for `x509`.",
                          "type": "string"
                        },
                        "verificationMethod": {
                          "description": "Verification method descriptor.",
                          "anyOf": [
                            {
                              "type": "object",
                              "propertyNames": {
                                "type": "string"
                              },
                              "additionalProperties": {}
                            },
                            {
                              "type": "string"
                            }
                          ]
                        }
                      },
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "version",
                  "attestationLoS",
                  "bindingType"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "embeddedDisclosurePolicy": {
            "description": "Optional embedded disclosure policy.",
            "anyOf": [
              {
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "attestationBased",
                        "description": "Attestation-based policy discriminator."
                      },
                      "values": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "properties": {
                            "claims": {
                              "description": "Claims constraints considered by policy evaluation.",
                              "type": "array",
                              "items": {}
                            },
                            "credentials": {
                              "type": "array",
                              "items": {},
                              "description": "Credential constraints considered by policy evaluation."
                            },
                            "credential_sets": {
                              "description": "Optional credential set constraints.",
                              "type": "array",
                              "items": {}
                            }
                          },
                          "required": [
                            "credentials"
                          ],
                          "additionalProperties": false
                        },
                        "description": "Attestation requirements used for policy enforcement."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "none",
                        "description": "No disclosure policy enforcement."
                      }
                    },
                    "required": [
                      "policy"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "allowList",
                        "description": "Allow-list based policy discriminator."
                      },
                      "values": {
                        "type": "array",
                        "items": {
                          "type": "string"
                        },
                        "description": "Allowed values for policy checks."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "rootOfTrust",
                        "description": "Root-of-trust policy discriminator."
                      },
                      "values": {
                        "type": "string",
                        "description": "Root-of-trust identifier or reference."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "Embedded disclosure policy configuration."
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "id",
          "config",
          "fields"
        ],
        "additionalProperties": false,
        "description": "Payload for creating credential issuance configuration.",
        "$defs": {
          "__schema0": {
            "type": "object",
            "properties": {
              "path": {
                "type": "array",
                "items": {
                  "type": [
                    "string",
                    "number",
                    "null"
                  ]
                },
                "description": "Path to this claim inside the credential payload."
              },
              "type": {
                "type": "string",
                "enum": [
                  "string",
                  "number",
                  "integer",
                  "boolean",
                  "object",
                  "array"
                ],
                "description": "Data type of the claim value."
              },
              "format": {
                "description": "JSON Schema format of a \"string\" claim: \"date\" for an RFC 3339 full-date (YYYY-MM-DD), \"date-time\" for an RFC 3339 date-time. Claims that do not match are refused at issuance. mDOC credentials encode the claim as full-date (CBOR tag 1004, RFC 8943) or tdate (CBOR tag 0, in UTC with whole seconds); SD-JWT VC credentials issue the string unchanged. Only allowed with type \"string\".",
                "type": "string",
                "enum": [
                  "date",
                  "date-time"
                ]
              },
              "defaultValue": {
                "description": "Optional default value for this field."
              },
              "mandatory": {
                "description": "Whether the field is required at issuance time.",
                "type": "boolean"
              },
              "disclosable": {
                "description": "Whether the claim is selectively disclosable.",
                "type": "boolean"
              },
              "namespace": {
                "description": "Optional namespace for claim grouping.",
                "type": "string"
              },
              "display": {
                "description": "Localized display metadata for this field.",
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "locale": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Locale tag for the display entry."
                    },
                    "name": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Human-readable field name."
                    },
                    "description": {
                      "description": "Optional field description for this locale.",
                      "type": "string"
                    }
                  },
                  "required": [
                    "locale",
                    "name"
                  ],
                  "additionalProperties": false
                }
              },
              "constraints": {
                "description": "Optional JSON Schema 2020-12 validation keywords for the claim value. Only the JSON Schema keywords listed under Constraints in the claims documentation are accepted (validation keywords such as pattern, minLength or enum, subschemas such as items or properties, and annotations); other keys, such as $ref or format (use the field's format instead), are refused.",
                "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
              },
              "children": {
                "description": "Nested child claim definitions for object or array fields.",
                "type": "array",
                "items": {
                  "$ref": "#/$defs/CredentialConfigCreate/$defs/__schema0"
                }
              }
            },
            "required": [
              "path",
              "type"
            ],
            "additionalProperties": false
          },
          "ClaimConstraints": {
            "type": "object",
            "properties": {
              "type": {},
              "enum": {},
              "const": {},
              "multipleOf": {},
              "maximum": {},
              "exclusiveMaximum": {},
              "minimum": {},
              "exclusiveMinimum": {},
              "maxLength": {},
              "minLength": {},
              "pattern": {},
              "maxItems": {},
              "minItems": {},
              "uniqueItems": {},
              "maxContains": {},
              "minContains": {},
              "maxProperties": {},
              "minProperties": {},
              "required": {},
              "dependentRequired": {},
              "title": {},
              "description": {},
              "default": {},
              "examples": {},
              "deprecated": {},
              "readOnly": {},
              "writeOnly": {},
              "$comment": {},
              "items": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "contains": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "additionalProperties": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "propertyNames": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "not": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "if": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "then": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "else": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "unevaluatedItems": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "unevaluatedProperties": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "prefixItems": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "allOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "anyOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "oneOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "properties": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "patternProperties": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "dependentSchemas": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              }
            },
            "additionalProperties": false
          }
        },
        "title": "CredentialConfigCreate"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v6/IssuanceConfigFile.schema.json",
    "title": "IssuanceConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v6/IssuanceConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "$ref": "#/$defs/IssuanceConfig"
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "IssuanceConfig": {
        "type": "object",
        "properties": {
          "batchSize": {
            "description": "Optional issuance batch size.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "dPopRequired": {
            "description": "Require DPoP proofs for issuance endpoints.",
            "type": "boolean"
          },
          "walletAttestationRequired": {
            "description": "Default wallet attestation requirement for managed authorization servers.",
            "type": "boolean"
          },
          "walletProviderTrustLists": {
            "description": "Shared wallet provider trust lists for key attestations and default authorization server wallet authentication.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "trustListId": {
                  "type": "string",
                  "minLength": 1
                },
                "url": {
                  "description": "URL of the wallet provider trust list.",
                  "type": "string",
                  "format": "uri"
                },
                "verifierKey": {
                  "description": "Optional verifier key material used for trust list verification.",
                  "type": "object",
                  "propertyNames": {
                    "type": "string"
                  },
                  "additionalProperties": {}
                },
                "verifierKeyPem": {
                  "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                  "type": "string",
                  "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                },
                "verifierX509Der": {
                  "description": "Optional verifier certificate in DER/base64 form.",
                  "type": "string"
                }
              },
              "additionalProperties": false
            }
          },
          "walletAttestationStatusCheckMode": {
            "description": "Status check mode for key attestations at the credential endpoint, and default for wallet attestations at managed authorization servers: strict, best_effort (default) or disabled.",
            "anyOf": [
              {
                "type": "string",
                "enum": [
                  "strict",
                  "best_effort",
                  "disabled"
                ]
              },
              {
                "type": "null"
              }
            ]
          },
          "authorizationServers": {
            "minItems": 1,
            "type": "array",
            "items": {
              "oneOf": [
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "external",
                      "description": "Use an externally managed authorization server."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "issuer": {
                      "type": "string",
                      "format": "uri",
                      "description": "Issuer URL for the external authorization server."
                    },
                    "sessionBinding": {
                      "description": "Explicit mapping from an external access-token claim to an existing issuance session.",
                      "type": "object",
                      "properties": {
                        "method": {
                          "type": "string",
                          "const": "access_token_claim",
                          "description": "Read the correlation value from a configured access-token claim."
                        },
                        "claim": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Claim name that contains the issuance-session correlation value."
                        }
                      },
                      "required": [
                        "method",
                        "claim"
                      ],
                      "additionalProperties": false
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "issuer"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "oid4vp",
                      "description": "Use OID4VP-based authorization server chaining."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "presentationConfigId": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Presentation configuration id used during authorization."
                    },
                    "immediateWalletRedirect": {
                      "description": "Redirect wallets immediately after authorization response creation.",
                      "type": "boolean"
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "ID of a key chain with usage type \"authorizationServer\" that signs the issued access tokens. Without it, the tenant's authorization server key chain signs them.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "walletAttestationStatusCheckMode": {
                      "description": "Status check mode for wallet attestations at this authorization server. Omit to inherit the issuance default.",
                      "type": "string",
                      "enum": [
                        "strict",
                        "best_effort",
                        "disabled"
                      ]
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "presentationConfigId"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "chained",
                      "description": "Use upstream OIDC as authorization source."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "upstream": {
                      "type": "object",
                      "properties": {
                        "issuer": {
                          "type": "string",
                          "format": "uri",
                          "description": "Upstream OIDC issuer URL."
                        },
                        "clientId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Client id for upstream OIDC authentication."
                        },
                        "clientSecret": {
                          "description": "Optional client secret for upstream OIDC authentication.",
                          "type": "string",
                          "minLength": 1
                        },
                        "scopes": {
                          "description": "Optional scopes requested from the upstream issuer.",
                          "type": "array",
                          "items": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "required": [
                        "issuer",
                        "clientId"
                      ],
                      "additionalProperties": false,
                      "description": "Upstream OIDC connection settings."
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "ID of a key chain with usage type \"authorizationServer\" that signs the issued access tokens. Without it, the tenant's authorization server key chain signs them.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "walletAttestationStatusCheckMode": {
                      "description": "Status check mode for wallet attestations at this authorization server. Omit to inherit the issuance default.",
                      "type": "string",
                      "enum": [
                        "strict",
                        "best_effort",
                        "disabled"
                      ]
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "upstream"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "built-in",
                      "description": "Use EUDIPLO built-in authorization server."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "ID of a key chain with usage type \"authorizationServer\" that signs the issued access tokens. Without it, the tenant's authorization server key chain signs them.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "walletAttestationStatusCheckMode": {
                      "description": "Status check mode for wallet attestations at this authorization server. Omit to inherit the issuance default.",
                      "type": "string",
                      "enum": [
                        "strict",
                        "best_effort",
                        "disabled"
                      ]
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id"
                  ],
                  "additionalProperties": false
                }
              ],
              "description": "Supported authorization server configurations."
            },
            "description": "Configured authorization server entries."
          },
          "federation": {
            "description": "Optional OpenID Federation settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "role": {
                    "description": "Federation role for this issuer.",
                    "type": "string",
                    "enum": [
                      "trust_anchor",
                      "intermediate",
                      "leaf"
                    ]
                  },
                  "mode": {
                    "description": "Federation operation mode.",
                    "type": "string",
                    "enum": [
                      "federation-only",
                      "hybrid"
                    ]
                  },
                  "entityId": {
                    "description": "Entity Identifier of the tenant's federation entity, usually {PUBLIC_URL}/issuers/{tenantId}: an https URL with a host and without query or fragment (OpenID Federation 1.0 Section 1.2). http is accepted only when OUTBOUND_URL_ALLOW_HTTP is true.",
                    "type": "string",
                    "pattern": "^(https?:\\/\\/[^\\s?#]+)?$"
                  },
                  "enforceSigningPolicy": {
                    "description": "Enforce strict signing policy checks.",
                    "type": "boolean"
                  },
                  "cacheTtlSeconds": {
                    "description": "Cache time-to-live for federation metadata in seconds.",
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 9007199254740991
                  },
                  "trustAnchors": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "entityId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Federation trust anchor entity id."
                        },
                        "entityConfigurationUri": {
                          "type": "string",
                          "format": "uri",
                          "description": "Entity configuration URI for the trust anchor."
                        }
                      },
                      "required": [
                        "entityId",
                        "entityConfigurationUri"
                      ],
                      "additionalProperties": false
                    },
                    "description": "Federation trust anchors."
                  },
                  "entityTypes": {
                    "description": "Roles the entity configuration publishes metadata for. Defaults to openid_credential_issuer.",
                    "minItems": 1,
                    "type": "array",
                    "items": {
                      "type": "string",
                      "enum": [
                        "openid_credential_issuer",
                        "openid_credential_verifier"
                      ]
                    }
                  },
                  "authorityHints": {
                    "description": "authority_hints of the entity configuration: the superiors that issue a subordinate statement about this entity. Defaults to the trust anchor entity ids.",
                    "type": "array",
                    "items": {
                      "type": "string",
                      "format": "uri"
                    }
                  },
                  "entityKeyChainId": {
                    "description": "Key chain with usage type 'federation' that signs the entity configuration. Without it, a federation key chain of the tenant is used; set it when the tenant has several.",
                    "type": "string",
                    "minLength": 1
                  },
                  "entityConfigurationLifetimeSeconds": {
                    "description": "Lifetime (exp - iat) of the entity configuration in seconds. Defaults to 86400.",
                    "type": "integer",
                    "minimum": 60,
                    "maximum": 31536000
                  },
                  "trustMarks": {
                    "description": "Trust mark JWTs issued to this entity, published in the entity configuration.",
                    "type": "array",
                    "items": {
                      "type": "string",
                      "minLength": 1
                    }
                  },
                  "entityMetadata": {
                    "description": "Informational federation_entity metadata of the entity configuration.",
                    "type": "object",
                    "properties": {
                      "organization_name": {
                        "type": "string",
                        "minLength": 1
                      },
                      "contacts": {
                        "minItems": 1,
                        "type": "array",
                        "items": {
                          "type": "string",
                          "minLength": 1
                        }
                      },
                      "logo_uri": {
                        "type": "string",
                        "format": "uri"
                      },
                      "policy_uri": {
                        "type": "string",
                        "format": "uri"
                      },
                      "homepage_uri": {
                        "type": "string",
                        "format": "uri"
                      }
                    },
                    "additionalProperties": false
                  },
                  "includeTrustChain": {
                    "description": "Add the trust chain of this entity as trust_chain header to federation SD-JWT VCs and OID4VP request objects.",
                    "type": "boolean"
                  }
                },
                "required": [
                  "trustAnchors"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "registrationCertificate": {
            "description": "Optional registration certificate settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "enabled": {
                    "description": "Enable issuer registration certificate support.",
                    "type": "boolean"
                  },
                  "mode": {
                    "description": "How registration certificate data is provided.",
                    "type": "string",
                    "enum": [
                      "import",
                      "generate"
                    ]
                  },
                  "jwt": {
                    "description": "Optional registration certificate JWT when using import mode.",
                    "type": "string"
                  },
                  "privacyPolicy": {
                    "description": "Optional privacy policy URI.",
                    "type": "string"
                  },
                  "supportUri": {
                    "description": "Optional support URI.",
                    "type": "string"
                  },
                  "renewal": {
                    "description": "When a generated certificate is renewed. onCredentialConfigChange (default): in the background after a credential or issuance configuration changes, and when issuer metadata is built. onMetadataRequest: only when issuer metadata is built. manual: only with Regenerate now. In every mode a missing or expired certificate is requested when issuer metadata is built.",
                    "type": "string",
                    "enum": [
                      "onCredentialConfigChange",
                      "onMetadataRequest",
                      "manual"
                    ]
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "display": {
            "description": "Localized issuer metadata shown to wallets.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "name": {
                  "description": "Issuer display name.",
                  "type": "string"
                },
                "locale": {
                  "description": "Locale tag for this display entry.",
                  "type": "string"
                },
                "logo": {
                  "description": "Optional issuer logo metadata.",
                  "type": "object",
                  "properties": {
                    "uri": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Logo URI."
                    },
                    "alt_text": {
                      "description": "Optional localized alternative text.",
                      "type": "string"
                    }
                  },
                  "required": [
                    "uri"
                  ],
                  "additionalProperties": {}
                }
              },
              "additionalProperties": {}
            }
          },
          "notificationEndpointEnabled": {
            "description": "Whether the OID4VCI notification endpoint is exposed for this issuance configuration.",
            "type": "boolean"
          },
          "credentialResponseEncryption": {
            "description": "Enable encrypted credential responses.",
            "type": "boolean"
          },
          "credentialRequestEncryption": {
            "description": "Require encrypted credential requests.",
            "type": "boolean"
          },
          "txCodeMaxAttempts": {
            "description": "Maximum verification attempts for transaction codes. Null resets to defaults.",
            "anyOf": [
              {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          },
          "offerLifetimeSeconds": {
            "description": "Default lifetime of credential offers in seconds. Can be overridden per offer request. Null or unset: offers do not expire.",
            "anyOf": [
              {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "authorizationServers"
        ],
        "additionalProperties": false,
        "title": "IssuanceConfig"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v6/PresentationConfigFile.schema.json",
    "title": "PresentationConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v6/PresentationConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/PresentationConfigCreateDto"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "PresentationConfigCreateDto": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Presentation configuration identifier."
          },
          "description": {
            "description": "Optional presentation configuration description.",
            "type": [
              "string",
              "null"
            ]
          },
          "lifeTime": {
            "description": "Presentation request lifetime in seconds.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "skewSeconds": {
            "description": "Clock skew tolerance in seconds.",
            "type": "integer",
            "minimum": 0,
            "maximum": 9007199254740991
          },
          "statusCheckMode": {
            "description": "Revocation/status check mode.",
            "type": "string",
            "enum": [
              "strict",
              "best_effort",
              "disabled"
            ]
          },
          "dcql_query": {
            "type": "object",
            "properties": {
              "credentials": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "oneOf": [
                    {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "minLength": 1,
                          "pattern": "^[A-Za-z0-9_-]+$",
                          "description": "Credential query identifier."
                        },
                        "multiple": {
                          "description": "Allow multiple matching credentials.",
                          "type": "boolean"
                        },
                        "claim_sets": {
                          "description": "Optional claim set constraints.",
                          "type": "array",
                          "items": {
                            "type": "array",
                            "items": {
                              "type": "string"
                            }
                          }
                        },
                        "trusted_authorities": {
                          "description": "Optional trusted authority constraints.",
                          "type": "array",
                          "items": {
                            "oneOf": [
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "etsi_tl",
                                    "description": "Trusted authority type discriminator for ETSI trust lists."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "anyOf": [
                                        {
                                          "type": "object",
                                          "properties": {
                                            "format": {
                                              "description": "Format of the list: a List of Trusted Entities (ETSI TS 119 602) as JWT. Default.",
                                              "type": "string",
                                              "const": "lote"
                                            },
                                            "trustListId": {
                                              "description": "Optional trust list id reference.",
                                              "type": "string"
                                            },
                                            "url": {
                                              "description": "Optional trust list URL reference.",
                                              "anyOf": [
                                                {
                                                  "type": "string",
                                                  "format": "uri"
                                                },
                                                {
                                                  "type": "string",
                                                  "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                                }
                                              ]
                                            },
                                            "verifierKey": {
                                              "description": "Optional verifier key material.",
                                              "type": "object",
                                              "propertyNames": {
                                                "type": "string"
                                              },
                                              "additionalProperties": {}
                                            },
                                            "verifierX509Der": {
                                              "description": "Optional verifier certificate in DER/base64 form.",
                                              "type": "string"
                                            }
                                          },
                                          "additionalProperties": false
                                        },
                                        {
                                          "type": "object",
                                          "properties": {
                                            "format": {
                                              "type": "string",
                                              "const": "trusted-list",
                                              "description": "Format of the list: an ETSI TS 119 612 Trusted List or list of trusted lists as XML."
                                            },
                                            "url": {
                                              "anyOf": [
                                                {
                                                  "type": "string",
                                                  "format": "uri"
                                                },
                                                {
                                                  "type": "string",
                                                  "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                                }
                                              ],
                                              "description": "URL of the Trusted List, or of a list of trusted lists (LOTL) whose national lists are followed."
                                            },
                                            "signingCertificates": {
                                              "minItems": 1,
                                              "type": "array",
                                              "items": {
                                                "type": "string",
                                                "minLength": 1,
                                                "pattern": "^[A-Za-z0-9+/\\s]+={0,2}$"
                                              },
                                              "description": "Base64 DER certificates one of which must have signed the list: for a list of trusted lists, the signing certificates its operator publishes; for a national list, its scheme operator certificates."
                                            },
                                            "schemeTerritories": {
                                              "description": "For a list of trusted lists: the SchemeTerritory values of the national lists to follow, such as DE. All when absent.",
                                              "minItems": 1,
                                              "type": "array",
                                              "items": {
                                                "type": "string",
                                                "minLength": 1
                                              }
                                            }
                                          },
                                          "required": [
                                            "format",
                                            "url",
                                            "signingCertificates"
                                          ],
                                          "additionalProperties": false
                                        }
                                      ],
                                      "description": "Reference to a trust list used for authority verification."
                                    },
                                    "description": "Trust list references for ETSI TL verification."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "openid_federation",
                                    "description": "Trusted authority type discriminator for OpenID Federation."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "string"
                                    },
                                    "description": "OpenID Federation authority identifiers."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              }
                            ]
                          }
                        },
                        "format": {
                          "type": "string",
                          "const": "dc+sd-jwt",
                          "description": "Credential format discriminator."
                        },
                        "meta": {
                          "type": "object",
                          "properties": {
                            "vct_values": {
                              "minItems": 1,
                              "type": "array",
                              "items": {
                                "type": "string"
                              },
                              "description": "Accepted VCT values."
                            }
                          },
                          "required": [
                            "vct_values"
                          ],
                          "additionalProperties": false
                        },
                        "claims": {
                          "description": "Optional claim-level constraints.",
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "id": {
                                "description": "Optional claim query id.",
                                "type": "string"
                              },
                              "path": {
                                "type": "array",
                                "items": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "description": "Path to the claim value in presented credentials."
                              },
                              "values": {
                                "description": "Optional allowed values for the claim. A disclosed value must equal one of them in type and value.",
                                "minItems": 1,
                                "type": "array",
                                "items": {
                                  "anyOf": [
                                    {
                                      "type": "string"
                                    },
                                    {
                                      "type": "integer",
                                      "minimum": -9007199254740991,
                                      "maximum": 9007199254740991
                                    },
                                    {
                                      "type": "boolean"
                                    }
                                  ]
                                }
                              }
                            },
                            "required": [
                              "path"
                            ],
                            "additionalProperties": false
                          }
                        }
                      },
                      "required": [
                        "id",
                        "format",
                        "meta"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "minLength": 1,
                          "pattern": "^[A-Za-z0-9_-]+$",
                          "description": "Credential query identifier."
                        },
                        "multiple": {
                          "description": "Allow multiple matching credentials.",
                          "type": "boolean"
                        },
                        "claim_sets": {
                          "description": "Optional claim set constraints.",
                          "type": "array",
                          "items": {
                            "type": "array",
                            "items": {
                              "type": "string"
                            }
                          }
                        },
                        "trusted_authorities": {
                          "description": "Optional trusted authority constraints.",
                          "type": "array",
                          "items": {
                            "oneOf": [
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "etsi_tl",
                                    "description": "Trusted authority type discriminator for ETSI trust lists."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "anyOf": [
                                        {
                                          "type": "object",
                                          "properties": {
                                            "format": {
                                              "description": "Format of the list: a List of Trusted Entities (ETSI TS 119 602) as JWT. Default.",
                                              "type": "string",
                                              "const": "lote"
                                            },
                                            "trustListId": {
                                              "description": "Optional trust list id reference.",
                                              "type": "string"
                                            },
                                            "url": {
                                              "description": "Optional trust list URL reference.",
                                              "anyOf": [
                                                {
                                                  "type": "string",
                                                  "format": "uri"
                                                },
                                                {
                                                  "type": "string",
                                                  "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                                }
                                              ]
                                            },
                                            "verifierKey": {
                                              "description": "Optional verifier key material.",
                                              "type": "object",
                                              "propertyNames": {
                                                "type": "string"
                                              },
                                              "additionalProperties": {}
                                            },
                                            "verifierX509Der": {
                                              "description": "Optional verifier certificate in DER/base64 form.",
                                              "type": "string"
                                            }
                                          },
                                          "additionalProperties": false
                                        },
                                        {
                                          "type": "object",
                                          "properties": {
                                            "format": {
                                              "type": "string",
                                              "const": "trusted-list",
                                              "description": "Format of the list: an ETSI TS 119 612 Trusted List or list of trusted lists as XML."
                                            },
                                            "url": {
                                              "anyOf": [
                                                {
                                                  "type": "string",
                                                  "format": "uri"
                                                },
                                                {
                                                  "type": "string",
                                                  "pattern": "^<TENANT_URL>(?:\\/.*)?$"
                                                }
                                              ],
                                              "description": "URL of the Trusted List, or of a list of trusted lists (LOTL) whose national lists are followed."
                                            },
                                            "signingCertificates": {
                                              "minItems": 1,
                                              "type": "array",
                                              "items": {
                                                "type": "string",
                                                "minLength": 1,
                                                "pattern": "^[A-Za-z0-9+/\\s]+={0,2}$"
                                              },
                                              "description": "Base64 DER certificates one of which must have signed the list: for a list of trusted lists, the signing certificates its operator publishes; for a national list, its scheme operator certificates."
                                            },
                                            "schemeTerritories": {
                                              "description": "For a list of trusted lists: the SchemeTerritory values of the national lists to follow, such as DE. All when absent.",
                                              "minItems": 1,
                                              "type": "array",
                                              "items": {
                                                "type": "string",
                                                "minLength": 1
                                              }
                                            }
                                          },
                                          "required": [
                                            "format",
                                            "url",
                                            "signingCertificates"
                                          ],
                                          "additionalProperties": false
                                        }
                                      ],
                                      "description": "Reference to a trust list used for authority verification."
                                    },
                                    "description": "Trust list references for ETSI TL verification."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "type": {
                                    "type": "string",
                                    "const": "openid_federation",
                                    "description": "Trusted authority type discriminator for OpenID Federation."
                                  },
                                  "values": {
                                    "type": "array",
                                    "items": {
                                      "type": "string"
                                    },
                                    "description": "OpenID Federation authority identifiers."
                                  }
                                },
                                "required": [
                                  "type",
                                  "values"
                                ],
                                "additionalProperties": false
                              }
                            ]
                          }
                        },
                        "format": {
                          "type": "string",
                          "const": "mso_mdoc",
                          "description": "Credential format discriminator."
                        },
                        "meta": {
                          "type": "object",
                          "properties": {
                            "doctype_value": {
                              "type": "string",
                              "minLength": 1,
                              "description": "Expected mDoc doctype value."
                            }
                          },
                          "required": [
                            "doctype_value"
                          ],
                          "additionalProperties": false
                        },
                        "claims": {
                          "description": "Optional mDoc claim-level constraints.",
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "id": {
                                "description": "Optional claim query id.",
                                "type": "string"
                              },
                              "path": {
                                "type": "array",
                                "items": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "description": "Path to the claim value in presented credentials."
                              },
                              "values": {
                                "description": "Optional allowed values for the claim. A disclosed value must equal one of them in type and value.",
                                "minItems": 1,
                                "type": "array",
                                "items": {
                                  "anyOf": [
                                    {
                                      "type": "string"
                                    },
                                    {
                                      "type": "integer",
                                      "minimum": -9007199254740991,
                                      "maximum": 9007199254740991
                                    },
                                    {
                                      "type": "boolean"
                                    }
                                  ]
                                }
                              },
                              "intent_to_retain": {
                                "description": "Whether relying party intends to retain the claim.",
                                "type": "boolean"
                              }
                            },
                            "required": [
                              "path"
                            ],
                            "additionalProperties": false
                          }
                        }
                      },
                      "required": [
                        "id",
                        "format",
                        "meta"
                      ],
                      "additionalProperties": false
                    }
                  ]
                },
                "description": "Credential queries requested by the verifier."
              },
              "credential_sets": {
                "description": "Optional higher-level credential set requirements.",
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "options": {
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "minItems": 1,
                        "type": "array",
                        "items": {
                          "type": "string"
                        }
                      },
                      "description": "Alternative credential query id combinations."
                    },
                    "required": {
                      "description": "Whether this credential set is mandatory.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "options"
                  ],
                  "additionalProperties": false
                }
              }
            },
            "required": [
              "credentials"
            ],
            "additionalProperties": false,
            "description": "DCQL query defining requested credentials and claims."
          },
          "transaction_data": {
            "description": "Optional transaction data descriptors.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "description": "Transaction data type identifier."
                    },
                    "credential_ids": {
                      "type": "array",
                      "items": {
                        "type": "string"
                      },
                      "description": "Credential query ids this transaction data applies to."
                    },
                    "payload": {
                      "description": "Transaction details. Required for TS12 SCA transaction data."
                    }
                  },
                  "required": [
                    "type",
                    "credential_ids"
                  ],
                  "additionalProperties": {}
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "registration_cert": {
            "description": "Registration certificate from a registrar, with the purpose and privacy policy it is requested with.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "jwt": {
                    "description": "Registration certificate JWT issued by a registrar. Attached to every request object as is; it must be valid and authorize every credential the DCQL query requests.",
                    "type": "string",
                    "minLength": 1
                  },
                  "purpose": {
                    "description": "Why the data is requested (GDPR purpose), one text per language. Used when a certificate is requested from a registrar.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "lang": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Language tag of the text, such as en or pt-BR. The EUDI Hub takes two-letter codes only."
                        },
                        "content": {
                          "type": "string",
                          "minLength": 1,
                          "description": "The purpose in that language."
                        }
                      },
                      "required": [
                        "lang",
                        "content"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "privacy_policy": {
                    "description": "URL of the privacy policy that applies to this request. Used when a certificate is requested from a registrar.",
                    "type": "string",
                    "minLength": 1
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "webhookEndpointId": {
            "description": "Optional webhook endpoint id for presentation callbacks.",
            "type": [
              "string",
              "null"
            ]
          },
          "attached": {
            "description": "Optional attachments included with presentation requests.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "format": {
                      "type": "string",
                      "description": "Attachment format identifier."
                    },
                    "data": {
                      "description": "Attachment payload."
                    },
                    "credential_ids": {
                      "description": "Optional credential query ids bound to this attachment.",
                      "type": "array",
                      "items": {
                        "type": "string"
                      }
                    }
                  },
                  "required": [
                    "format",
                    "data"
                  ],
                  "additionalProperties": false
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "redirectUri": {
            "description": "Optional redirect URI after presentation completion.",
            "type": [
              "string",
              "null"
            ]
          },
          "accessKeyChainId": {
            "description": "Optional key chain id for access token/auth operations.",
            "type": [
              "string",
              "null"
            ]
          },
          "allowedOrigins": {
            "description": "Origins (http(s)://host[:port]) of the web pages allowed to request this presentation over the Digital Credentials API. When set, dc-api and iso-18013-7 offers are refused for any other expected_origin, and an offer without expected_origin uses the only listed origin. Unset: any expected_origin is accepted. Not used for uri requests.",
            "anyOf": [
              {
                "maxItems": 100,
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^(?:https:\\/\\/(?:[a-z0-9.-]+|\\[[0-9a-f:.]+\\])(?::(?:[1-9]|[1-9][0-9]|[1-35-9][0-9]{2}|4[0-35-9][0-9]|44[0-24-9]|[1-9][0-9]{3,4}))?|http:\\/\\/(?:[a-z0-9.-]+|\\[[0-9a-f:.]+\\])(?::(?:[1-9]|[1-79][0-9]|8[1-9]|[1-9][0-9]{2,4}))?)$"
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "readerAuth": {
            "description": "Whether reader authentication is required for mDoc requests.",
            "type": [
              "boolean",
              "null"
            ]
          },
          "allowUntrustedIssuers": {
            "description": "Accept DCQL credential queries without trusted_authorities. Credentials of such queries are verified without checking their issuer: any issuer with a valid signature is accepted. For development and interoperability tests only. Defaults to false.",
            "type": "boolean"
          },
          "allowOverasking": {
            "description": "Attach a registration certificate (registration_cert.jwt) that does not authorize every credential the DCQL query requests: the overasking check is skipped, the certificate's other checks still apply. Without a registration certificate it has no effect. For development and interoperability tests only. Defaults to false.",
            "type": "boolean"
          }
        },
        "required": [
          "id",
          "dcql_query"
        ],
        "additionalProperties": false,
        "title": "PresentationConfigCreateDto"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v7/CredentialConfigFile.schema.json",
    "title": "CredentialConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v7/CredentialConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "allOf": [
          {
            "$ref": "#/$defs/CredentialConfigCreate"
          },
          {
            "type": "object",
            "required": [
              "id"
            ],
            "properties": {
              "id": {
                "type": "string",
                "minLength": 1
              }
            }
          }
        ]
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "CredentialConfigCreate": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "Credential configuration identifier."
          },
          "description": {
            "description": "Optional description for operators and tooling.",
            "type": [
              "string",
              "null"
            ]
          },
          "config": {
            "type": "object",
            "properties": {
              "format": {
                "type": "string",
                "enum": [
                  "mso_mdoc",
                  "dc+sd-jwt"
                ],
                "description": "Credential format emitted by this configuration."
              },
              "display": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "locale": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Language tag of this entry, for example en-US. Each locale may appear once."
                    },
                    "name": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Credential name shown by wallets."
                    },
                    "description": {
                      "description": "Optional description of the credential for this locale.",
                      "type": "string"
                    },
                    "background_color": {
                      "description": "Optional background color for card-style rendering, as a CSS Color Level 3 numerical value: #rgb, #rrggbb, transparent, or lowercase rgb(), rgba(), hsl() or hsla() with comma-separated values. Without it, wallets use their own.",
                      "type": "string",
                      "pattern": "^(?:#(?:[0-9a-fA-F]{3}){1,2}|rgb\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *\\)|rgb\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|rgba\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|rgba\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|hsl\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|hsla\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|transparent)$"
                    },
                    "text_color": {
                      "description": "Optional text color for card-style rendering, as a CSS Color Level 3 numerical value: #rgb, #rrggbb, transparent, or lowercase rgb(), rgba(), hsl() or hsla() with comma-separated values. Without it, wallets use their own.",
                      "type": "string",
                      "pattern": "^(?:#(?:[0-9a-fA-F]{3}){1,2}|rgb\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *\\)|rgb\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|rgba\\( *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?\\d+ *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|rgba\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|hsl\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *\\)|hsla\\( *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)% *, *[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+) *\\)|transparent)$"
                    },
                    "background_image": {
                      "description": "Optional background image.",
                      "type": "object",
                      "properties": {
                        "uri": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Image URI."
                        }
                      },
                      "required": [
                        "uri"
                      ],
                      "additionalProperties": false
                    },
                    "logo": {
                      "description": "Optional logo image.",
                      "type": "object",
                      "properties": {
                        "uri": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Image URI."
                        }
                      },
                      "required": [
                        "uri"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "required": [
                    "locale",
                    "name"
                  ],
                  "additionalProperties": false
                },
                "description": "Display metadata shown by wallets, one entry per locale."
              },
              "scope": {
                "description": "Optional OAuth scope associated with this credential type.",
                "type": "string"
              },
              "docType": {
                "description": "Optional mDoc document type.",
                "type": "string"
              },
              "keyAttestationsRequired": {
                "description": "Optional key attestation requirements.",
                "type": "object",
                "properties": {
                  "key_storage": {
                    "description": "Required key storage attestations.",
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "user_authentication": {
                    "description": "Required user authentication attestations.",
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  }
                },
                "additionalProperties": false
              },
              "proofTypesSupported": {
                "description": "Supported proof types for issuance requests.",
                "type": "array",
                "items": {
                  "type": "string",
                  "enum": [
                    "jwt",
                    "attestation"
                  ]
                }
              },
              "credentialReusePolicy": {
                "description": "Optional PID/EAA reuse policy published in credential metadata.",
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string",
                    "minLength": 1
                  },
                  "options": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "details": {
                          "minItems": 1,
                          "type": "array",
                          "items": {
                            "type": "string",
                            "enum": [
                              "once_only",
                              "limited_time",
                              "limited-time",
                              "rotating-batch",
                              "per-relying-party"
                            ]
                          }
                        },
                        "batch_size": {
                          "type": "integer",
                          "minimum": 2,
                          "maximum": 9007199254740991
                        },
                        "reissue_trigger_unused": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 9007199254740991
                        },
                        "reissue_trigger_lifetime_left": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 9007199254740991
                        }
                      },
                      "required": [
                        "details"
                      ],
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "id"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "format",
              "display"
            ],
            "additionalProperties": false,
            "description": "Issuer metadata-facing credential configuration."
          },
          "fields": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/CredentialConfigCreate/$defs/__schema0"
            },
            "description": "Claim field definitions for credential issuance."
          },
          "attributeProviderId": {
            "description": "Optional attribute provider id used to resolve claim values.",
            "type": [
              "string",
              "null"
            ]
          },
          "webhookEndpointId": {
            "description": "Receives the wallet unit revocation webhook (revokeWithWalletUnit). Not used for notifications: they go to the webhook endpoint of the offer.",
            "type": [
              "string",
              "null"
            ]
          },
          "policyId": {
            "description": "Optional issuance policy (ID) whose rules this configuration must meet; a configuration that contradicts it is rejected. Every credential issued under it carries the policy OID as `credential_policy_oid`, and the session records the policy ID and version.",
            "anyOf": [
              {
                "type": "string",
                "minLength": 1,
                "maxLength": 255,
                "pattern": "^[A-Za-z0-9._-]+$"
              },
              {
                "type": "null"
              }
            ]
          },
          "vct": {
            "description": "Optional VCT value or structured VCT metadata.",
            "anyOf": [
              {
                "type": "string"
              },
              {
                "type": "object",
                "properties": {
                  "vct": {
                    "description": "VCT identifier.",
                    "type": "string"
                  },
                  "name": {
                    "description": "Human-readable VCT name.",
                    "type": "string"
                  },
                  "description": {
                    "description": "Optional VCT description.",
                    "type": "string"
                  },
                  "extends": {
                    "description": "Optional base VCT reference.",
                    "type": "string"
                  },
                  "extends#integrity": {
                    "description": "Integrity hash for the extends reference.",
                    "type": "string"
                  },
                  "schema_uri": {
                    "description": "Optional schema URI for the VCT.",
                    "type": "string"
                  },
                  "schema_uri#integrity": {
                    "description": "Integrity hash for schema_uri.",
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "keyBinding": {
            "description": "Enable key binding requirements.",
            "type": "boolean"
          },
          "keyChainId": {
            "description": "Optional key chain id used for credential signing.",
            "type": "string",
            "minLength": 1
          },
          "statusManagement": {
            "description": "Enable status management for issued credentials.",
            "type": "boolean"
          },
          "activeCredentials": {
            "description": "Optional issuer-side policy limiting simultaneously active credentials per subject. Requires statusManagement.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "enabled": {
                    "type": "boolean",
                    "description": "Ensure a subject has at most one active credential of this configuration."
                  },
                  "tracking": {
                    "description": "How the subject's active credential set is tracked. Only 'internal' (pseudonymous, issuer-side) is currently supported.",
                    "type": "string",
                    "enum": [
                      "internal"
                    ]
                  }
                },
                "required": [
                  "enabled"
                ],
                "additionalProperties": false,
                "description": "Issuer-side policy limiting the number of simultaneously active credentials per subject."
              },
              {
                "type": "null"
              }
            ]
          },
          "revokeWithWalletUnit": {
            "description": "Revoke issued credentials when the wallet unit attestation (the key attestation of the proof) they were bound to is revoked. Requires statusManagement and config.keyAttestationsRequired.",
            "type": "boolean"
          },
          "iaeActions": {
            "description": "Interactive authorization steps (a presentation or a web flow) that the wallet completes, in order, before the credential is issued.",
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "oneOf": [
                    {
                      "type": "object",
                      "properties": {
                        "type": {
                          "type": "string",
                          "const": "openid4vp_presentation",
                          "description": "Trigger an OpenID4VP presentation action."
                        },
                        "label": {
                          "description": "Optional UI label for the action.",
                          "type": "string"
                        },
                        "presentationConfigId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Presentation configuration id to execute."
                        }
                      },
                      "required": [
                        "type",
                        "presentationConfigId"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "type": {
                          "type": "string",
                          "const": "redirect_to_web",
                          "description": "Trigger a redirect-to-web action."
                        },
                        "label": {
                          "description": "Optional UI label for the action.",
                          "type": "string"
                        },
                        "url": {
                          "type": "string",
                          "format": "uri",
                          "description": "Destination URL for the redirect action."
                        },
                        "callbackUrl": {
                          "description": "Optional callback URL after redirect completion.",
                          "type": "string",
                          "format": "uri"
                        },
                        "description": {
                          "description": "Optional action description.",
                          "type": "string"
                        }
                      },
                      "required": [
                        "type",
                        "url"
                      ],
                      "additionalProperties": false
                    }
                  ],
                  "description": "In-app experience action definitions."
                }
              },
              {
                "type": "null"
              }
            ]
          },
          "sdJwtTrustFormat": {
            "description": "Trust format used for SD-JWT verification metadata.",
            "anyOf": [
              {
                "type": "string",
                "enum": [
                  "x5c",
                  "federation"
                ]
              },
              {
                "type": "null"
              }
            ]
          },
          "lifeTime": {
            "description": "Credential lifetime in seconds.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "schemaMeta": {
            "description": "Optional schema metadata and trust bindings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "id": {
                    "description": "Optional schema metadata identifier.",
                    "type": "string"
                  },
                  "name": {
                    "description": "Optional schema metadata name.",
                    "type": "string"
                  },
                  "version": {
                    "type": "string",
                    "description": "Schema metadata version."
                  },
                  "rulebookURI": {
                    "description": "Optional rulebook URI reference.",
                    "type": "string"
                  },
                  "attestationLoS": {
                    "type": "string",
                    "enum": [
                      "iso_18045_high",
                      "iso_18045_moderate",
                      "iso_18045_enhanced-basic",
                      "iso_18045_basic"
                    ],
                    "description": "Assurance level for attestation requirements."
                  },
                  "bindingType": {
                    "type": "string",
                    "enum": [
                      "claim",
                      "key",
                      "biometric",
                      "none"
                    ],
                    "description": "Subject binding type."
                  },
                  "schemaURIs": {
                    "description": "Optional schema URI entries.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "credentialConfigId": {
                          "description": "Optional credential configuration id this schema URI applies to.",
                          "type": "string"
                        },
                        "format": {
                          "description": "Optional credential format for this schema URI.",
                          "type": "string"
                        },
                        "uri": {
                          "description": "Schema URI reference.",
                          "type": "string"
                        },
                        "meta": {
                          "description": "Optional metadata attached to the schema URI.",
                          "type": "object",
                          "propertyNames": {
                            "type": "string"
                          },
                          "additionalProperties": {}
                        }
                      },
                      "additionalProperties": false
                    }
                  },
                  "trustedAuthorities": {
                    "description": "Optional trusted authority entries.",
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "trustListId": {
                          "description": "Optional trust list id.",
                          "type": "string"
                        },
                        "frameworkType": {
                          "description": "Trust framework type. `x509` takes a root certificate in `value` and no `verificationMethod`.",
                          "type": "string",
                          "enum": [
                            "aki",
                            "etsi_tl",
                            "openid_federation",
                            "x509"
                          ]
                        },
                        "value": {
                          "description": "Framework-specific authority value, for example the trust list URL for `etsi_tl` or the root certificate (base64 DER or PEM) for `x509`.",
                          "type": "string"
                        },
                        "verificationMethod": {
                          "description": "Verification method descriptor.",
                          "anyOf": [
                            {
                              "type": "object",
                              "propertyNames": {
                                "type": "string"
                              },
                              "additionalProperties": {}
                            },
                            {
                              "type": "string"
                            }
                          ]
                        }
                      },
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "version",
                  "attestationLoS",
                  "bindingType"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "embeddedDisclosurePolicy": {
            "description": "Optional embedded disclosure policy.",
            "anyOf": [
              {
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "attestationBased",
                        "description": "Attestation-based policy discriminator."
                      },
                      "values": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "properties": {
                            "claims": {
                              "description": "Claims constraints considered by policy evaluation.",
                              "type": "array",
                              "items": {}
                            },
                            "credentials": {
                              "type": "array",
                              "items": {},
                              "description": "Credential constraints considered by policy evaluation."
                            },
                            "credential_sets": {
                              "description": "Optional credential set constraints.",
                              "type": "array",
                              "items": {}
                            }
                          },
                          "required": [
                            "credentials"
                          ],
                          "additionalProperties": false
                        },
                        "description": "Attestation requirements used for policy enforcement."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "none",
                        "description": "No disclosure policy enforcement."
                      }
                    },
                    "required": [
                      "policy"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "allowList",
                        "description": "Allow-list based policy discriminator."
                      },
                      "values": {
                        "type": "array",
                        "items": {
                          "type": "string"
                        },
                        "description": "Allowed values for policy checks."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "policy": {
                        "type": "string",
                        "const": "rootOfTrust",
                        "description": "Root-of-trust policy discriminator."
                      },
                      "values": {
                        "type": "string",
                        "description": "Root-of-trust identifier or reference."
                      }
                    },
                    "required": [
                      "policy",
                      "values"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "Embedded disclosure policy configuration."
              },
              {
                "type": "null"
              }
            ]
          },
          "subjectBinding": {
            "description": "Optional check that the claims to issue (from the attribute provider, the offer or a deferred completion) belong to the person whose credential was presented before issuance.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "credentialQueryId": {
                    "description": "Credential query ID (DCQL `credentials[].id`) of the presented PID. Optional when the wallet presented exactly one credential query.",
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 256
                  },
                  "fields": {
                    "minItems": 1,
                    "maxItems": 32,
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "presented": {
                          "minItems": 1,
                          "maxItems": 16,
                          "type": "array",
                          "items": {
                            "anyOf": [
                              {
                                "type": "string",
                                "minLength": 1,
                                "maxLength": 256
                              },
                              {
                                "type": "integer",
                                "minimum": 0,
                                "maximum": 9007199254740991
                              }
                            ]
                          },
                          "description": "Path of the claim in the presented credential, for example [\"family_name\"]. For mDOC, the element identifier without its namespace."
                        },
                        "source": {
                          "minItems": 1,
                          "maxItems": 16,
                          "type": "array",
                          "items": {
                            "anyOf": [
                              {
                                "type": "string",
                                "minLength": 1,
                                "maxLength": 256
                              },
                              {
                                "type": "integer",
                                "minimum": 0,
                                "maximum": 9007199254740991
                              }
                            ]
                          },
                          "description": "Path of the claim in the claims to issue (from the attribute provider, the offer or the deferred completion), for example [\"surname\"]."
                        },
                        "normalize": {
                          "description": "Normalisations applied to both values before they are compared: case (lower case), diacritics (accents removed), whitespace (trimmed, inner runs collapsed to one space), date (dates in YYYY-MM-DD, YYYYMMDD, DD.MM.YYYY or ISO 8601 date-time compared by calendar date). Without any, the values must be equal after Unicode NFC normalisation.",
                          "maxItems": 4,
                          "type": "array",
                          "items": {
                            "type": "string",
                            "enum": [
                              "case",
                              "diacritics",
                              "whitespace",
                              "date"
                            ]
                          }
                        }
                      },
                      "required": [
                        "presented",
                        "source"
                      ],
                      "additionalProperties": false,
                      "description": "One pair of claims that must hold the same value."
                    },
                    "description": "Claim pairs to compare (at most 32); all must match."
                  },
                  "onMatch": {
                    "description": "Action when every pair matches: issue (default), defer or reject.",
                    "type": "string",
                    "enum": [
                      "issue",
                      "defer",
                      "reject"
                    ]
                  },
                  "onMismatch": {
                    "description": "Action when a pair differs: issue, defer or reject (default).",
                    "type": "string",
                    "enum": [
                      "issue",
                      "defer",
                      "reject"
                    ]
                  },
                  "onIncomplete": {
                    "description": "Action when a claim is missing on either side, or no presented credential is found: issue, defer or reject (default).",
                    "type": "string",
                    "enum": [
                      "issue",
                      "defer",
                      "reject"
                    ]
                  }
                },
                "required": [
                  "fields"
                ],
                "additionalProperties": false,
                "description": "Checks that the claims to issue (from the attribute provider, the offer or a deferred completion) belong to the person whose credential (usually the PID) was presented before issuance. The attribute provider response then has to carry the session ID."
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "id",
          "config",
          "fields"
        ],
        "additionalProperties": false,
        "description": "Payload for creating credential issuance configuration.",
        "$defs": {
          "__schema0": {
            "type": "object",
            "properties": {
              "path": {
                "type": "array",
                "items": {
                  "type": [
                    "string",
                    "number",
                    "null"
                  ]
                },
                "description": "Path to this claim inside the credential payload."
              },
              "type": {
                "type": "string",
                "enum": [
                  "string",
                  "number",
                  "integer",
                  "boolean",
                  "object",
                  "array"
                ],
                "description": "Data type of the claim value."
              },
              "format": {
                "description": "JSON Schema format of a \"string\" claim: \"date\" for an RFC 3339 full-date (YYYY-MM-DD), \"date-time\" for an RFC 3339 date-time. Claims that do not match are refused at issuance. mDOC credentials encode the claim as full-date (CBOR tag 1004, RFC 8943) or tdate (CBOR tag 0, in UTC with whole seconds); SD-JWT VC credentials issue the string unchanged. Only allowed with type \"string\".",
                "type": "string",
                "enum": [
                  "date",
                  "date-time"
                ]
              },
              "defaultValue": {
                "description": "Optional default value for this field."
              },
              "mandatory": {
                "description": "Whether the field is required at issuance time.",
                "type": "boolean"
              },
              "disclosable": {
                "description": "Whether the claim is selectively disclosable.",
                "type": "boolean"
              },
              "namespace": {
                "description": "Optional namespace for claim grouping.",
                "type": "string"
              },
              "display": {
                "description": "Localized display metadata for this field.",
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "locale": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Locale tag for the display entry."
                    },
                    "name": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Human-readable field name."
                    },
                    "description": {
                      "description": "Optional field description for this locale.",
                      "type": "string"
                    }
                  },
                  "required": [
                    "locale",
                    "name"
                  ],
                  "additionalProperties": false
                }
              },
              "constraints": {
                "description": "Optional JSON Schema 2020-12 validation keywords for the claim value. Only the JSON Schema keywords listed under Constraints in the claims documentation are accepted (validation keywords such as pattern, minLength or enum, subschemas such as items or properties, and annotations); other keys, such as $ref or format (use the field's format instead), are refused.",
                "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
              },
              "children": {
                "description": "Nested child claim definitions for object or array fields.",
                "type": "array",
                "items": {
                  "$ref": "#/$defs/CredentialConfigCreate/$defs/__schema0"
                }
              }
            },
            "required": [
              "path",
              "type"
            ],
            "additionalProperties": false
          },
          "ClaimConstraints": {
            "type": "object",
            "properties": {
              "type": {},
              "enum": {},
              "const": {},
              "multipleOf": {},
              "maximum": {},
              "exclusiveMaximum": {},
              "minimum": {},
              "exclusiveMinimum": {},
              "maxLength": {},
              "minLength": {},
              "pattern": {},
              "maxItems": {},
              "minItems": {},
              "uniqueItems": {},
              "maxContains": {},
              "minContains": {},
              "maxProperties": {},
              "minProperties": {},
              "required": {},
              "dependentRequired": {},
              "title": {},
              "description": {},
              "default": {},
              "examples": {},
              "deprecated": {},
              "readOnly": {},
              "writeOnly": {},
              "$comment": {},
              "items": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "contains": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "additionalProperties": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "propertyNames": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "not": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "if": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "then": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "else": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "unevaluatedItems": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "unevaluatedProperties": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                  }
                ]
              },
              "prefixItems": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "allOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "anyOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "oneOf": {
                "type": "array",
                "items": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "properties": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "patternProperties": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              },
              "dependentSchemas": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "anyOf": [
                    {
                      "type": "boolean"
                    },
                    {
                      "$ref": "#/$defs/CredentialConfigCreate/$defs/ClaimConstraints"
                    }
                  ]
                }
              }
            },
            "additionalProperties": false
          }
        },
        "title": "CredentialConfigCreate"
      }
    }
  },
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://eudiplo.dev/schemas/v7/IssuanceConfigFile.schema.json",
    "title": "IssuanceConfigFile",
    "type": "object",
    "properties": {
      "$schema": {
        "type": "string",
        "const": "https://eudiplo.dev/schemas/v7/IssuanceConfigFile.schema.json"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "generation": {
            "type": "integer",
            "minimum": 1,
            "description": "Monotonically increasing configuration generation."
          },
          "ownership": {
            "type": "string",
            "enum": [
              "unmanaged",
              "file-managed"
            ],
            "description": "Requested ownership recorded when the document is applied."
          }
        },
        "additionalProperties": false
      },
      "spec": {
        "$ref": "#/$defs/IssuanceConfig"
      }
    },
    "required": [
      "$schema",
      "spec"
    ],
    "additionalProperties": false,
    "$defs": {
      "IssuanceConfig": {
        "type": "object",
        "properties": {
          "batchSize": {
            "description": "Optional issuance batch size.",
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "dPopRequired": {
            "description": "Require DPoP proofs for issuance endpoints.",
            "type": "boolean"
          },
          "walletAttestationRequired": {
            "description": "Default wallet attestation requirement for managed authorization servers.",
            "type": "boolean"
          },
          "walletProviderTrustLists": {
            "description": "Shared wallet provider trust lists for key attestations and default authorization server wallet authentication.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "trustListId": {
                  "type": "string",
                  "minLength": 1
                },
                "url": {
                  "description": "URL of the wallet provider trust list.",
                  "type": "string",
                  "format": "uri"
                },
                "verifierKey": {
                  "description": "Optional verifier key material used for trust list verification.",
                  "type": "object",
                  "propertyNames": {
                    "type": "string"
                  },
                  "additionalProperties": {}
                },
                "verifierKeyPem": {
                  "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                  "type": "string",
                  "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                },
                "verifierX509Der": {
                  "description": "Optional verifier certificate in DER/base64 form.",
                  "type": "string"
                }
              },
              "additionalProperties": false
            }
          },
          "walletAttestationStatusCheckMode": {
            "description": "Status check mode for key attestations at the credential endpoint, and default for wallet attestations at managed authorization servers: strict, best_effort (default) or disabled.",
            "anyOf": [
              {
                "type": "string",
                "enum": [
                  "strict",
                  "best_effort",
                  "disabled"
                ]
              },
              {
                "type": "null"
              }
            ]
          },
          "authorizationServers": {
            "minItems": 1,
            "type": "array",
            "items": {
              "oneOf": [
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "external",
                      "description": "Use an externally managed authorization server."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "issuer": {
                      "type": "string",
                      "format": "uri",
                      "description": "Issuer URL for the external authorization server."
                    },
                    "sessionBinding": {
                      "description": "Explicit mapping from an external access-token claim to an existing issuance session.",
                      "type": "object",
                      "properties": {
                        "method": {
                          "type": "string",
                          "const": "access_token_claim",
                          "description": "Read the correlation value from a configured access-token claim."
                        },
                        "claim": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Claim name that contains the issuance-session correlation value."
                        }
                      },
                      "required": [
                        "method",
                        "claim"
                      ],
                      "additionalProperties": false
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "issuer"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "oid4vp",
                      "description": "Use OID4VP-based authorization server chaining."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "presentationConfigId": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Presentation configuration id used during authorization."
                    },
                    "immediateWalletRedirect": {
                      "description": "Redirect wallets immediately after authorization response creation.",
                      "type": "boolean"
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "ID of a key chain with usage type \"authorizationServer\" that signs the issued access tokens. Without it, the tenant's authorization server key chain signs them.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "walletAttestationStatusCheckMode": {
                      "description": "Status check mode for wallet attestations at this authorization server. Omit to inherit the issuance default.",
                      "type": "string",
                      "enum": [
                        "strict",
                        "best_effort",
                        "disabled"
                      ]
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "presentationConfigId"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "chained",
                      "description": "Use upstream OIDC as authorization source."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "upstream": {
                      "type": "object",
                      "properties": {
                        "issuer": {
                          "type": "string",
                          "format": "uri",
                          "description": "Upstream OIDC issuer URL."
                        },
                        "clientId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Client id for upstream OIDC authentication."
                        },
                        "clientSecret": {
                          "description": "Optional client secret for upstream OIDC authentication.",
                          "type": "string",
                          "minLength": 1
                        },
                        "scopes": {
                          "description": "Optional scopes requested from the upstream issuer.",
                          "type": "array",
                          "items": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "required": [
                        "issuer",
                        "clientId"
                      ],
                      "additionalProperties": false,
                      "description": "Upstream OIDC connection settings."
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "ID of a key chain with usage type \"authorizationServer\" that signs the issued access tokens. Without it, the tenant's authorization server key chain signs them.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "walletAttestationStatusCheckMode": {
                      "description": "Status check mode for wallet attestations at this authorization server. Omit to inherit the issuance default.",
                      "type": "string",
                      "enum": [
                        "strict",
                        "best_effort",
                        "disabled"
                      ]
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id",
                    "upstream"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "object",
                  "properties": {
                    "type": {
                      "type": "string",
                      "const": "built-in",
                      "description": "Use EUDIPLO built-in authorization server."
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Authorization server identifier."
                    },
                    "token": {
                      "description": "Optional token issuance settings.",
                      "type": "object",
                      "properties": {
                        "lifetimeSeconds": {
                          "description": "Access token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        },
                        "signingKeyId": {
                          "description": "ID of a key chain with usage type \"authorizationServer\" that signs the issued access tokens. Without it, the tenant's authorization server key chain signs them.",
                          "type": "string",
                          "minLength": 1
                        },
                        "refreshTokenEnabled": {
                          "description": "Enable issuing refresh tokens.",
                          "type": "boolean"
                        },
                        "refreshTokenExpiresInSeconds": {
                          "description": "Refresh token lifetime in seconds.",
                          "type": "number",
                          "minimum": 60
                        }
                      },
                      "additionalProperties": false
                    },
                    "requireDPoP": {
                      "description": "Require DPoP proofs for token/credential requests.",
                      "type": "boolean"
                    },
                    "walletAttestationRequired": {
                      "description": "Require wallet attestation for this authorization server.",
                      "type": "boolean"
                    },
                    "walletProviderTrustLists": {
                      "description": "Optional wallet provider trust list references for this authorization server.",
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "trustListId": {
                            "type": "string",
                            "minLength": 1
                          },
                          "url": {
                            "description": "URL of the wallet provider trust list.",
                            "type": "string",
                            "format": "uri"
                          },
                          "verifierKey": {
                            "description": "Optional verifier key material used for trust list verification.",
                            "type": "object",
                            "propertyNames": {
                              "type": "string"
                            },
                            "additionalProperties": {}
                          },
                          "verifierKeyPem": {
                            "description": "Optional verifier public key in SPKI PEM form (-----BEGIN PUBLIC KEY-----).",
                            "type": "string",
                            "pattern": "^\\s*-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\\s]+-----END PUBLIC KEY-----\\s*$"
                          },
                          "verifierX509Der": {
                            "description": "Optional verifier certificate in DER/base64 form.",
                            "type": "string"
                          }
                        },
                        "additionalProperties": false
                      }
                    },
                    "walletAttestationStatusCheckMode": {
                      "description": "Status check mode for wallet attestations at this authorization server. Omit to inherit the issuance default.",
                      "type": "string",
                      "enum": [
                        "strict",
                        "best_effort",
                        "disabled"
                      ]
                    },
                    "label": {
                      "description": "Optional display label for UI selection.",
                      "type": "string"
                    },
                    "enabled": {
                      "description": "Whether this authorization server entry is enabled.",
                      "type": "boolean"
                    }
                  },
                  "required": [
                    "type",
                    "id"
                  ],
                  "additionalProperties": false
                }
              ],
              "description": "Supported authorization server configurations."
            },
            "description": "Configured authorization server entries."
          },
          "federation": {
            "description": "Optional OpenID Federation settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "role": {
                    "description": "Federation role for this issuer.",
                    "type": "string",
                    "enum": [
                      "trust_anchor",
                      "intermediate",
                      "leaf"
                    ]
                  },
                  "mode": {
                    "description": "Federation operation mode.",
                    "type": "string",
                    "enum": [
                      "federation-only",
                      "hybrid"
                    ]
                  },
                  "entityId": {
                    "description": "Entity Identifier of the tenant's federation entity, usually {PUBLIC_URL}/issuers/{tenantId}: an https URL with a host and without query or fragment (OpenID Federation 1.0 Section 1.2). http is accepted only when OUTBOUND_URL_ALLOW_HTTP is true.",
                    "type": "string",
                    "pattern": "^(https?:\\/\\/[^\\s?#]+)?$"
                  },
                  "enforceSigningPolicy": {
                    "description": "Enforce strict signing policy checks.",
                    "type": "boolean"
                  },
                  "cacheTtlSeconds": {
                    "description": "Cache time-to-live for federation metadata in seconds.",
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 9007199254740991
                  },
                  "trustAnchors": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "entityId": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Federation trust anchor entity id."
                        },
                        "entityConfigurationUri": {
                          "type": "string",
                          "format": "uri",
                          "description": "Entity configuration URI for the trust anchor."
                        }
                      },
                      "required": [
                        "entityId",
                        "entityConfigurationUri"
                      ],
                      "additionalProperties": false
                    },
                    "description": "Federation trust anchors."
                  },
                  "entityTypes": {
                    "description": "Roles the entity configuration publishes metadata for. Defaults to openid_credential_issuer.",
                    "minItems": 1,
                    "type": "array",
                    "items": {
                      "type": "string",
                      "enum": [
                        "openid_credential_issuer",
                        "openid_credential_verifier"
                      ]
                    }
                  },
                  "authorityHints": {
                    "description": "authority_hints of the entity configuration: the superiors that issue a subordinate statement about this entity. Defaults to the trust anchor entity ids.",
                    "type": "array",
                    "items": {
                      "type": "string",
                      "format": "uri"
                    }
                  },
                  "entityKeyChainId": {
                    "description": "Key chain with usage type 'federation' that signs the entity configuration. Without it, a federation key chain of the tenant is used; set it when the tenant has several.",
                    "type": "string",
                    "minLength": 1
                  },
                  "entityConfigurationLifetimeSeconds": {
                    "description": "Lifetime (exp - iat) of the entity configuration in seconds. Defaults to 86400.",
                    "type": "integer",
                    "minimum": 60,
                    "maximum": 31536000
                  },
                  "trustMarks": {
                    "description": "Trust mark JWTs issued to this entity, published in the entity configuration.",
                    "type": "array",
                    "items": {
                      "type": "string",
                      "minLength": 1
                    }
                  },
                  "entityMetadata": {
                    "description": "Informational federation_entity metadata of the entity configuration.",
                    "type": "object",
                    "properties": {
                      "organization_name": {
                        "type": "string",
                        "minLength": 1
                      },
                      "contacts": {
                        "minItems": 1,
                        "type": "array",
                        "items": {
                          "type": "string",
                          "minLength": 1
                        }
                      },
                      "logo_uri": {
                        "type": "string",
                        "format": "uri"
                      },
                      "policy_uri": {
                        "type": "string",
                        "format": "uri"
                      },
                      "homepage_uri": {
                        "type": "string",
                        "format": "uri"
                      }
                    },
                    "additionalProperties": false
                  },
                  "includeTrustChain": {
                    "description": "Add the trust chain of this entity as trust_chain header to federation SD-JWT VCs and OID4VP request objects.",
                    "type": "boolean"
                  }
                },
                "required": [
                  "trustAnchors"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "registrationCertificate": {
            "description": "Optional registration certificate settings.",
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "enabled": {
                    "description": "Enable issuer registration certificate support.",
                    "type": "boolean"
                  },
                  "jwt": {
                    "description": "Registration certificate JWT issued by a registrar, advertised in the issuer metadata while it is valid.",
                    "type": "string"
                  },
                  "privacyPolicy": {
                    "description": "Privacy policy URI of the issuer. Stored only; EUDIPLO and the EUDI Hub request do not use it.",
                    "type": "string"
                  },
                  "supportUri": {
                    "description": "Support URI of the issuer, kept for requesting a new certificate.",
                    "type": "string"
                  }
                },
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "display": {
            "description": "Localized issuer metadata shown to wallets.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "name": {
                  "description": "Issuer display name.",
                  "type": "string"
                },
                "locale": {
                  "description": "Locale tag for this display entry.",
                  "type": "string"
                },
                "logo": {
                  "description": "Optional issuer logo metadata.",
                  "type": "object",
                  "properties": {
                    "uri": {
                      "type": "string",
                      "minLength": 1,
                      "description": "Logo URI."
                    },
                    "alt_text": {
                      "description": "Optional localized alternative text.",
                      "type": "string"
                    }
                  },
                  "required": [
                    "uri"
                  ],
                  "additionalProperties": {}
                }
              },
              "additionalProperties": {}
            }
          },
          "notificationEndpointEnabled": {
            "description": "Whether the OID4VCI notification endpoint is exposed for this issuance configuration.",
            "type": "boolean"
          },
          "credentialResponseEncryption": {
            "description": "Enable encrypted credential responses.",
            "type": "boolean"
          },
          "credentialRequestEncryption": {
            "description": "Require encrypted credential requests.",
            "type": "boolean"
          },
          "txCodeMaxAttempts": {
            "description": "Maximum verification attempts for transaction codes. Null resets to defaults.",
            "anyOf": [
              {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          },
          "offerLifetimeSeconds": {
            "description": "Default lifetime of credential offers in seconds. Can be overridden per offer request. Null or unset: offers do not expire.",
            "anyOf": [
              {
                "type": "integer",
                "minimum": 1,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "authorizationServers"
        ],
        "additionalProperties": false,
        "title": "IssuanceConfig"
      }
    }
  }
];
