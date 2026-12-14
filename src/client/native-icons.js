/**
 * Locally copied DSH icon SVG geometry (not runtime imports or lookalike drawings).
 * Source: DSH 0.3.0-rc.1, the installed source of @deepseek-ai/dsh-client-ui-primitives,
 * dsh-client-ui-conversation and dsh-client-ui-chat; each file is hashed in
 * NATIVE_ICON_SOURCE_SHA256. Fifty-two shapes are the ICON_ARTWORK glyphs of
 * dsh-client-ui-primitives/src/client/icons/artwork.ts, which the app publishes as the
 * ICON_SYMBOLS[dsw-icon-<glyph>-regular] sprite and draws through its Icon…Regular components;
 * the other nine come from the component sources named in NATIVE_ICON_SOURCES, and one
 * (bolt-fill) is Radix Icons' lightning bolt. Every shape was compared with that source
 * (the fourteen that differ from 0.2.2-rc.5 carry a COPY note saying how).
 * Symbol-to-semantic-role mapping is explicit below. $stroke is the source's regular/medium
 * stroke-width parameter (1 / 1.3). The source's vector-effect="non-scaling-stroke" is not
 * carried, as it never was: a glyph drawn at a size other than its viewBox size scales its
 * stroke with its shape here, where the app keeps it at 1 or 1.3 px. No native CSS hash
 * classes are required. Spinner animation belongs to the caller; running is the static
 * FishLogo. File sheet marks alone replace private static neutral tokens with a host alias.
 */
import React from 'react';


function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

export const NATIVE_ICON_VERSION = '0.3.0-rc.1';

/** SHA-256 of each installed file under @deepseek-ai/ that NATIVE_ICON_DATA was copied from. */
export const NATIVE_ICON_SOURCE_SHA256 = freeze({
  'dsh-client-ui-primitives/src/client/icons/artwork.ts': 'dd9a9be60f93882822562940f0236fb9ee253ae3c9712516d26d2fc316ec8edc',
  'dsh-client-ui-primitives/src/client/icons/shared-artwork.tsx': '69bcd3f9ff01213fc161e7971ef72b93ff9d02d429cca1d13254c5ecf177adc3',
  'dsh-client-ui-primitives/src/client/FileTypeIcon.tsx': 'f92e6ac71b25e3e6de9be891ae11274eb4eca9486cc0f2b6ddc20e5b76a29353',
  'dsh-client-ui-primitives/src/client/FishLogo.tsx': '284e14941ee40ecb3473f424866a2f9370fb28ecdb8e5f1bbd8b1af295e5ddeb',
  'dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx': 'bc481f0ffd6937ca7e68c53ea3ff331407ba9026ea29d8091d52c0c2c975f327',
  'dsh-client-ui-chat/src/client/chat/RunningWhaleTail.tsx': '0ddb0ab3819c0eb3b8a5ab96d8c3d5ada30771fa66d16e594faa5e552161905d'
});

export const NATIVE_ICON_DATA = freeze({
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['queue-outline'] (line 98); the app draws it at 14.
  "queue-outline": [
    "svg",
    {"xmlns": "http://www.w3.org/2000/svg", "viewBox": "0 0 16 16", "fill": "none", "strokeWidth": "$stroke"},
    [
      ["path", {"d": "M5 6.75H11", "stroke": "currentColor"}, []],
      ["path", {"d": "M5 9H8", "stroke": "currentColor"}, []],
      ["path", {"d": "M2.37067 11.2497C1.5872 9.89252 1.32042 8.29798 1.61945 6.7597C1.91847 5.22141 2.76317 3.84293 3.99801 2.87809C5.23285 1.91325 6.7747 1.427 8.33964 1.50888C9.90458 1.59076 11.3873 2.23526 12.5147 3.32369C13.6422 4.41232 14.3384 5.8717 14.4751 7.43304C14.6118 8.99438 14.1797 10.5525 13.2585 11.8205C12.3372 13.0885 10.9889 13.9809 9.4617 14.3334C8.18666 14.6277 6.8587 14.529 5.64964 14.0601C5.17095 13.8745 4.76937 13.4929 4.26509 13.3963C3.67389 13.2832 2.95232 13.5595 2.0377 14.3334", "stroke": "currentColor"}, []]
    ]
  ],
  "browse-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M4.9375 5.90295H11.0625",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M4.9375 9.02991H8.27841",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M12.5 1.32617C13.3039 1.32617 14 1.95171 14 2.77637V13.2246C13.9996 14.0489 13.3036 14.6738 12.5 14.6738H3.5C2.69637 14.6738 2.00042 14.0489 2 13.2246V2.77637C2 1.95171 2.69613 1.32617 3.5 1.32617H12.5ZM3.5 2.32617C3.1993 2.32617 3 2.55186 3 2.77637V13.2246C3.00044 13.4489 3.19963 13.6738 3.5 13.6738H12.5C12.8004 13.6738 12.9996 13.4489 13 13.2246V2.77637C13 2.55186 12.8007 2.32617 12.5 2.32617H3.5Z",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['api-outline'] (line 83), regular stroke. Changed since 0.2.2-rc.5: the chevron now runs from (2,3) to (2,13) where 0.2.2-rc.5 had (3,4) to (3,12), and the line 9→14 at y 13 where it had 9→13 at y 12.
  "api-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M2 3L7 8L2 13",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M9 13H14",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "sparkle": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M5.875 3C5.875 6.33333 7.54167 8 10.875 8C7.54167 8 5.875 9.66667 5.875 13C5.875 9.66667 4.20833 8 0.875 8C4.20833 8 5.875 6.33333 5.875 3Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M12.375 1.55823C12.375 3.39156 13.2917 4.30823 15.125 4.30823C13.2917 4.30823 12.375 5.22489 12.375 7.05823C12.375 5.22489 11.4583 4.30823 9.625 4.30823C11.4583 4.30823 12.375 3.39156 12.375 1.55823Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M12.375 10.4418C12.375 11.7751 13.0417 12.4418 14.375 12.4418C13.0417 12.4418 12.375 13.1084 12.375 14.4418C12.375 13.1084 11.7083 12.4418 10.375 12.4418C11.7083 12.4418 12.375 11.7751 12.375 10.4418Z",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['close-fill'] (line 45), regular stroke. Changed since 0.2.2-rc.5: viewBox "1 1 14 14" where 0.2.2-rc.5 had "0 0 16 16"; the paths are unchanged.
  "close-fill": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "1 1 14 14",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M3.5 3.5L12.5 12.5",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M12.5 3.5L3.5 12.5",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "composer-send": [
    "svg",
    {
      "viewBox": "0 0 16 16"
    },
    [
      [
        "path",
        {
          "d": "M8.3125 0.980183C8.66767 1.0531 8.97902 1.20418 9.2627 1.43233C9.48724 1.61297 9.73029 1.85793 9.97949 2.10714L14.707 6.83468L13.293 8.24874L9 3.95577V15.0417H7V3.95577L2.70703 8.24874L1.29297 6.83468L6.02051 2.10714C6.26971 1.85793 6.51277 1.61297 6.7373 1.43233C6.97662 1.23986 7.28445 1.04402 7.6875 0.980183C7.8973 0.947006 8.1031 0.95516 8.3125 0.980183Z",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ],
  "composer-stop": [
    "svg",
    {
      "viewBox": "0 0 16 16"
    },
    [
      [
        "rect",
        {
          "x": "3",
          "y": "3",
          "width": "10",
          "height": "10",
          "rx": "3",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ],
  "composer-sending": [
    "svg",
    {
      "viewBox": "0 0 16 16"
    },
    [
      [
        "circle",
        {
          "cx": "8",
          "cy": "8",
          "r": "6",
          "fill": "none",
          "stroke": "currentColor",
          "strokeOpacity": "0.35",
          "strokeWidth": "2"
        },
        []
      ],
      [
        "path",
        {
          "d": "M8 2a6 6 0 0 1 6 6",
          "fill": "none",
          "stroke": "currentColor",
          "strokeWidth": "2",
          "strokeLinecap": "round"
        },
        []
      ]
    ]
  ],
  "send-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M6.97211 1.94476C7.55785 1.35914 8.50767 1.35919 9.09343 1.94476L13.921 6.77228L13.2138 7.47939L8.38632 2.65187C8.19108 2.45682 7.87443 2.45677 7.67922 2.65187L2.74397 7.58711L2.03687 6.88L6.97211 1.94476Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M7.97571 14.5732L8.02421 2.34139",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "stop-fill": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M12.5 2.5H3.5C2.94772 2.5 2.5 2.94772 2.5 3.5V12.5C2.5 13.0523 2.94772 13.5 3.5 13.5H12.5C13.0523 13.5 13.5 13.0523 13.5 12.5V3.5C13.5 2.94772 13.0523 2.5 12.5 2.5Z",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ],
  "loading-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M12.596 12.596C11.687 13.5049 10.5288 14.1239 9.26798 14.3747C8.00716 14.6255 6.70028 14.4968 5.51261 14.0048C4.32494 13.5129 3.30981 12.6798 2.59557 11.611C1.88134 10.5421 1.50008 9.2855 1.5 7.99998C1.50008 6.71446 1.88134 5.45783 2.59557 4.38898C3.30981 3.32013 4.32494 2.48707 5.51261 1.99513C6.70028 1.50319 8.00716 1.37447 9.26798 1.62524C10.5288 1.87602 11.687 2.49502 12.596 3.40398",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "plus-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M8 2V14",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M2 8H14",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "close-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M2.5 2.5L13.5 13.5",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M13.5 2.5L2.5 13.5",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['chevron-down-outline'] (line 39), regular stroke. Changed since 0.2.2-rc.5: viewBox "1 1 14 14" where 0.2.2-rc.5 had "0 0 16 16"; the path is unchanged.
  "chevron-down-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "1 1 14 14",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['chevron-right-outline'] (line 41), regular stroke. Changed since 0.2.2-rc.5: viewBox "1 1 14 14" where 0.2.2-rc.5 had "0 0 16 16"; the path is unchanged.
  "chevron-right-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "1 1 14 14",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M6 12L9.29289 8.70711C9.68342 8.31658 9.68342 7.68342 9.29289 7.29289L6 4",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['chevron-up-outline'] (line 43), regular stroke. Changed since 0.2.2-rc.5: viewBox "1 1 14 14" where 0.2.2-rc.5 had "0 0 16 16"; the path is unchanged.
  "chevron-up-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "1 1 14 14",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M12 10L8.70711 6.70711C8.31658 6.31658 7.68342 6.31658 7.29289 6.70711L4 10",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['chevron-left-outline'] (line 40), regular stroke. Changed since 0.2.2-rc.5: viewBox "1 1 14 14" where 0.2.2-rc.5 had "0 0 16 16"; the path is unchanged.
  "chevron-left-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "1 1 14 14",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M10 4L6.70711 7.29289C6.31658 7.68342 6.31658 8.31658 6.70711 8.70711L10 12",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "folder-close": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M1.50439 3.11059C1.50439 2.55831 1.95211 2.1106 2.50439 2.1106H5.43389C5.67773 2.1106 5.91318 2.19969 6.09593 2.36113L7.71649 3.79265C7.89924 3.95409 8.1347 4.04319 8.3785 4.04319H13.4958C14.0481 4.04319 14.4958 4.4909 14.4958 5.04319V12.8894C14.4958 13.4417 14.0481 13.8894 13.4958 13.8894H2.50439C1.95211 13.8894 1.50439 13.4417 1.50439 12.8894V4.04319V3.11059Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M3.63501 7.66614H12.3647",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "folder-open": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M2.55912 7.93683C2.67584 7.49906 3.0723 7.19446 3.52536 7.19446H13.6491C14.3061 7.19446 14.7846 7.81725 14.6153 8.45209L13.4411 12.856C13.3244 13.2938 12.9279 13.5984 12.4748 13.5984H2.35113C1.69411 13.5984 1.21562 12.9756 1.38489 12.3407L2.55912 7.93683Z",
          "fill": "currentColor",
          "opacity": "0.16"
        },
        []
      ],
      [
        "path",
        {
          "d": "M13.6491 6.69446C14.6346 6.69453 15.3522 7.62895 15.0983 8.58118L13.9245 12.9845C13.7494 13.6412 13.1539 14.0988 12.4743 14.0988H2.35126C1.36574 14.0988 0.648153 13.1643 0.902044 12.212L2.07587 7.80774C2.25102 7.15128 2.84567 6.69455 3.52509 6.69446H13.6491ZM3.52509 7.69446C3.29865 7.69455 3.10004 7.84674 3.04169 8.06555L1.86786 12.4698C1.78345 12.7872 2.02285 13.0988 2.35126 13.0988H12.4743C12.7007 13.0988 12.8992 12.9463 12.9577 12.7277L14.1325 8.32336C14.2171 8.00598 13.9776 7.69453 13.6491 7.69446H3.52509Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M4.7666 1.90137C5.13227 1.90144 5.48571 2.03525 5.75977 2.27734L7.27246 3.61328C7.36379 3.69382 7.48174 3.73828 7.60352 3.73828H12.3994C13.2276 3.73841 13.8993 4.41005 13.8994 5.23828V6.7168C13.8183 6.70327 13.735 6.69436 13.6494 6.69434H12.8994V5.23828C12.8993 4.96233 12.6754 4.73841 12.3994 4.73828H7.60352C7.23781 4.73828 6.88446 4.60438 6.61035 4.3623L5.09766 3.02637C5.00636 2.94576 4.88838 2.90144 4.7666 2.90137H2.0498C1.77366 2.90137 1.5498 3.12523 1.5498 3.40137V9.78223L0.902344 12.2119C0.648452 13.1642 1.36604 14.0986 2.35156 14.0986H2.0498C1.2214 14.0986 0.549838 13.427 0.549805 12.5986V3.40137C0.549805 2.57294 1.22138 1.90137 2.0498 1.90137H4.7666Z",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ],
  "panel-left-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M13.5 1.5H2.5C1.94772 1.5 1.5 1.94772 1.5 2.5V13.5C1.5 14.0523 1.94772 14.5 2.5 14.5H13.5C14.0523 14.5 14.5 14.0523 14.5 13.5V2.5C14.5 1.94772 14.0523 1.5 13.5 1.5Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M5.5 1.5V14.5",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "code-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M6.27612 1.5L4.52612 14.5",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M11.4739 1.5L9.72388 14.5",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M2.39868 5.5H14.0681",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M1.93188 10.5H13.6013",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "copy-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "rect",
        {
          "x": "1.52075",
          "y": "4.07373",
          "width": "10.3932",
          "height": "10.3932",
          "rx": "2",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M11.9792 1.53296C13.36 1.53296 14.4792 2.65225 14.4792 4.03296V9.42847C14.4792 10.3756 13.9521 11.1987 13.1755 11.6228V10.3298C13.3652 10.0787 13.4792 9.7674 13.4792 9.42847V4.03296C13.4792 3.20453 12.8077 2.53296 11.9792 2.53296H6.58374C6.27966 2.53301 5.99684 2.6235 5.7605 2.77905H4.42358C4.85652 2.03463 5.66056 1.53304 6.58374 1.53296H11.9792Z",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ],
  "check-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M2.25 8.5L5.49732 11.7473C5.90519 12.1552 6.57263 12.1344 6.95426 11.7018L13.75 4",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "wrap-fill": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none"
    },
    [
      [
        "path",
        {
          "d": "M10.9999 8C10.9999 6.89543 10.1046 6 9 6H4.5V5H9C10.6568 5 11.9999 6.34315 11.9999 8C11.9999 9.65685 10.6568 11 9 11H6.20703L6.85351 11.6465L6.14648 12.3535L4.64652 10.8536C4.45126 10.6583 4.45126 10.3417 4.64652 10.1464L6.14648 8.64648L6.85351 9.35352L6.20703 10H9C10.1046 10 10.9999 9.10457 10.9999 8Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M2 15H1V1H2V15Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M15 15H14V1H15V15Z",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ],
  "nowrap-fill": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none"
    },
    [
      [
        "path",
        {
          "d": "M2 15H1V1H2V15Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M12.3535 7.64645C12.5487 7.84171 12.5487 8.15829 12.3535 8.35355L9.85352 10.8535L9.14648 10.1465L10.793 8.5H3.5V7.5H10.793L9.14648 5.85352L9.85352 5.14648L12.3535 7.64645Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M15 15H14V1H15V15Z",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ],
  "agent-preset-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M6.51867 12.3282C7.29816 12.6011 8.16475 12.6514 9.02269 12.4216C9.57879 12.2726 10.0784 12.0185 10.5087 11.6888C10.7819 12.0555 11.1606 12.3304 11.5913 12.4805C10.9688 13.029 10.2149 13.4478 9.35911 13.6771C8.13946 14.0038 6.90632 13.8971 5.82126 13.4533C6.15821 13.1562 6.4021 12.7652 6.51867 12.3282ZM9.17629 2.89409C11.1101 3.34433 12.739 4.81872 13.2889 6.87043C13.4219 7.3665 13.4811 7.8649 13.4774 8.35466C13.0924 8.13213 12.6422 8.01837 12.1741 8.05276L12.1711 8.05257C12.1539 7.77199 12.109 7.48889 12.0334 7.20684C11.6363 5.72533 10.5048 4.6372 9.13549 4.22844C9.25559 3.87667 9.29214 3.49087 9.22309 3.09892C9.2108 3.02922 9.19451 2.96108 9.17629 2.89409ZM4.7311 3.89107L4.78302 4.11879C4.87648 4.4488 5.04146 4.74263 5.25579 4.98896C3.98078 6.01355 3.35848 7.72904 3.8089 9.41059C3.81828 9.44559 3.82866 9.48025 3.83885 9.51479C3.38217 9.61268 2.98548 9.84137 2.68107 10.1556C2.63414 10.022 2.5897 9.88632 2.55244 9.74726C1.93301 7.43489 2.86717 5.07173 4.71504 3.76697L4.7311 3.89107Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M7.99136 5.28105C8.87501 5.28105 9.59136 4.56471 9.59136 3.68105C9.59136 2.7974 8.87501 2.08105 7.99136 2.08105C7.1077 2.08105 6.39136 2.7974 6.39136 3.68105C6.39136 4.56471 7.1077 5.28105 7.99136 5.28105Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M3.94009 12.9417C4.82374 12.9417 5.54009 12.2254 5.54009 11.3417C5.54009 10.458 4.82374 9.7417 3.94009 9.7417C3.05643 9.7417 2.34009 10.458 2.34009 11.3417C2.34009 12.2254 3.05643 12.9417 3.94009 12.9417Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M12.0851 12.9417C12.9688 12.9417 13.6851 12.2254 13.6851 11.3417C13.6851 10.458 12.9688 9.7417 12.0851 9.7417C11.2015 9.7417 10.4851 10.458 10.4851 11.3417C10.4851 12.2254 11.2015 12.9417 12.0851 12.9417Z",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "users-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M6.18 8.2275C7.5620898 8.2275 8.6825 7.1070898 8.6825 5.725C8.6825 4.3429102 7.5620898 3.2225 6.18 3.2225C4.7979102 3.2225 3.6775 4.3429102 3.6775 5.725C3.6775 7.1070898 4.7979102 8.2275 6.18 8.2275Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M1.63 13.915C1.63 11.185 3.905 10.0475 6.18 10.0475C8.455 10.0475 10.73 11.185 10.73 13.915",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M10.275 3.359C11.3215 3.7685 12.0495 4.6785 12.0495 5.725C12.0495 6.7715 11.3215 7.6815 10.275 8.091",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M12.004 10.366C13.369 11.003 14.37 12.186 14.37 13.915",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['check-circle-outline'] (line 118), regular stroke. Changed since 0.2.2-rc.5: redrawn: a stroked circle (r 6.5) and a stroked tick, where 0.2.2-rc.5 drew a filled ring and a filled tick.
  "check-circle-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "circle",
        {
          "cx": "8",
          "cy": "8",
          "r": "6.5",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M4.5 8L7 10.5L11.5 6",
          "stroke": "currentColor",
          "strokeLinejoin": "round"
        },
        []
      ]
    ]
  ],
  "checklist-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      ["path", {"d": "M3.75 6.25C4.7165 6.25 5.5 5.4665 5.5 4.5C5.5 3.5335 4.7165 2.75 3.75 2.75C2.7835 2.75 2 3.5335 2 4.5C2 5.4665 2.7835 6.25 3.75 6.25Z", "stroke": "currentColor"}, []],
      ["path", {"d": "M7.5 4.5H13.5", "stroke": "currentColor"}, []],
      ["path", {"d": "M3.75 13.25C4.7165 13.25 5.5 12.4665 5.5 11.5C5.5 10.5335 4.7165 9.75 3.75 9.75C2.7835 9.75 2 10.5335 2 11.5C2 12.4665 2.7835 13.25 3.75 13.25Z", "stroke": "currentColor"}, []],
      ["path", {"d": "M7.5 11.5H13.5", "stroke": "currentColor"}, []]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['plan-outline'] (line 115), regular stroke. Changed since 0.2.2-rc.5: viewBox ".5 0 16 16" where 0.2.2-rc.5 had "0 0 16 16"; the paths are unchanged.
  "plan-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": ".5 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M4.9375 5.90295H11.0625",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M4.9375 9.02991H8.27841",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M12.5 1.32617C13.3039 1.32617 14 1.95171 14 2.77637V7.61328L13 8.68164V2.77637C13 2.55186 12.8007 2.32617 12.5 2.32617H3.5C3.1993 2.32617 3 2.55186 3 2.77637V13.2246C3.00044 13.4489 3.19963 13.6738 3.5 13.6738H8.32812L7.39258 14.6738H3.5C2.69637 14.6738 2.00042 14.0489 2 13.2246V2.77637C2 1.95171 2.69613 1.32617 3.5 1.32617H12.5Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M8.97212 14.3693C9.17511 14.5723 9.37811 14.7753 9.5811 14.9783C9.67012 14.8953 9.75914 14.8123 9.84815 14.7293C11.4505 13.2352 13.0528 11.7411 14.6551 10.247C14.7441 10.164 14.8331 10.081 14.9221 9.99803C14.5989 9.6748 14.2756 9.35157 13.9524 9.02834C13.8694 9.11736 13.7864 9.20637 13.7034 9.29539C12.2093 10.8977 10.7152 12.5 9.22113 14.1023C9.13813 14.1913 9.05513 14.2803 8.97212 14.3693Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M11.6323 13.7841C11.6323 14.0395 11.6323 14.295 11.6323 14.5504C11.6812 14.5523 11.7301 14.5543 11.779 14.5562C12.659 14.5913 13.539 14.6263 14.419 14.6614C14.4679 14.6633 14.5168 14.6653 14.5657 14.6672C14.5657 14.3339 14.5657 14.0006 14.5657 13.6672C14.5168 13.6692 14.4679 13.6711 14.419 13.6731C13.539 13.7081 12.659 13.7432 11.779 13.7783C11.7301 13.7802 11.6812 13.7821 11.6323 13.7841Z",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ],
  "context-injection-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M5 2.5H3.5C3.23478 2.5 2.98043 2.60536 2.79289 2.79289C2.60536 2.98043 2.5 3.23478 2.5 3.5V13.5C2.5 13.7652 2.60536 14.0196 2.79289 14.2071C2.98043 14.3946 3.23478 14.5 3.5 14.5H12.5C12.7652 14.5 13.0196 14.3946 13.2071 14.2071C13.3946 14.0196 13.5 13.7652 13.5 13.5V3.5C13.5 3.23478 13.3946 2.98043 13.2071 2.79289C13.0196 2.60536 12.7652 2.5 12.5 2.5H11",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M8 0.5V7.5",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M5.5 5L8 7.5L10.5 5",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M5.5 11H10.5",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['think-outline'] (line 56), regular stroke. Changed since 0.2.2-rc.5: viewBox ".75 .75 14.5 14.5" where 0.2.2-rc.5 had "0 0 16 16"; the paths are unchanged.
  "think-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": ".75 .75 14.5 14.5",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M10.2854 5.71481C12.9673 8.39663 14.1182 11.5938 12.8562 12.8559C11.5942 14.1179 8.39706 12.9669 5.71518 10.2851C3.03333 7.60323 1.88236 4.40608 3.14441 3.14403C4.40644 1.882 7.6036 3.03297 10.2854 5.71481Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M10.2854 10.2851C7.6036 12.9669 4.40644 14.1179 3.14441 12.8559C1.88236 11.5938 3.03333 8.39663 5.71518 5.71481C8.39706 3.03297 11.5942 1.882 12.8562 3.14403C14.1182 4.40608 12.9673 7.60323 10.2854 10.2851Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M8.86291 8.0002C8.86291 8.47549 8.47762 8.86087 8.00224 8.86087C7.52694 8.86087 7.1416 8.47549 7.1416 8.0002C7.1416 7.52485 7.52694 7.13953 8.00224 7.13953C8.47762 7.13953 8.86291 7.52485 8.86291 8.0002Z",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['clock-outline'] (line 95), regular stroke. Changed since 0.2.2-rc.5: redrawn: a stroked circle (r 6.5) and hands "M8 4V8.5L11 10", where 0.2.2-rc.5 drew the dial as a path and hands "M8 4.31V8.46L11 10.08".
  "clock-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "circle",
        {
          "cx": "8",
          "cy": "8",
          "r": "6.5",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M8 4V8.5L11 10",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['new-chat-outline'] (line 28): the app's own mark for starting a conversation.
  "new-chat-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M2.37091 11.2501C1.58745 9.89288 1.32067 8.29835 1.61969 6.76006C1.91872 5.22177 2.76342 3.8433 3.99826 2.87846C5.2331 1.91362 6.77494 1.42737 8.33988 1.50925C9.90482 1.59113 11.3875 2.23562 12.5149 3.32406C13.6425 4.41269 14.3387 5.87206 14.4754 7.4334C14.612 8.99474 14.18 10.5529 13.2587 11.8209C12.3375 13.0888 10.9891 13.9813 9.46194 14.3337C8.18691 14.628 6.85895 14.5294 5.64989 14.0605C5.1712 13.8748 4.76962 13.4932 4.26534 13.3967C3.67413 13.2835 2.95257 13.5598 2.03794 14.3337",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M8 5V11",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M5 8H11",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['layers-outline'] (line 26): the app's stack mark, for the memory of a host.
  "layers-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke",
      "strokeLinecap": "round",
      "strokeLinejoin": "round"
    },
    [
      [
        "path",
        {
          "d": "M8.481371 2.304371 a1.159971 1.159971 0 0 0-.962742 0 L2.547971 4.566371 a.580029 .580029 0 0 0 0 1.0614 l4.9764 2.267829 a1.159971 1.159971 0 0 0 .962829 0 l4.9764-2.262 a.580029 .580029 0 0 0 0-1.0614Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M2.199971 8 a.580029 .580029 0 0 0 .336429 .527829 l4.987971 2.267742 a1.159971 1.159971 0 0 0 .957 0 l4.9764-2.262 A.580029 .580029 0 0 0 13.800029 8",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M2.199971 10.899971 a.580029 .580029 0 0 0 .336429 .527829 l4.987971 2.267829 a1.159971 1.159971 0 0 0 .957 0 l4.9764-2.262 A.580029 .580029 0 0 0 13.800029 10.899971",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "pause-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M8 14.5C11.5899 14.5 14.5 11.5899 14.5 8C14.5 4.41015 11.5899 1.5 8 1.5C4.41015 1.5 1.5 4.41015 1.5 8C1.5 11.5899 4.41015 14.5 8 14.5Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M6.5 5V11",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M9.5 5V11",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "refresh-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M14.5001 8C14.5 9.28552 14.1188 10.5422 13.4045 11.611C12.6903 12.6799 11.6752 13.5129 10.4875 14.0049C9.29982 14.4968 7.99295 14.6255 6.73212 14.3747C5.4713 14.124 4.31314 13.505 3.4041 12.596C2.49514 11.687 1.87614 10.5288 1.62537 9.26798C1.37459 8.00716 1.50331 6.70028 1.99525 5.51261C2.48719 4.32494 3.32025 3.30981 4.3891 2.59557C5.45795 1.88134 6.71458 1.50008 8.0001 1.5C9.9001 1.5 11.7001 2.3 13.0001 3.6L14.5001 5.1",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M14.4999 1.5V5.1H10.8999",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "upload-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M8 10.0469V1.95317",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M4.25 5.70317L8 1.95317L11.75 5.70317",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M1.5 10.0469V13.158C1.5 13.3937 1.60536 13.6198 1.79289 13.7865C1.98043 13.9532 2.23478 14.0469 2.5 14.0469H13.5C13.7652 14.0469 14.0196 13.9532 14.2071 13.7865C14.3946 13.6198 14.5 13.3937 14.5 13.158V10.0469",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "download-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M8 1.95317V10.0469",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M4.25 6.29688L8 10.0469L11.75 6.29688",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M1.5 10.0469V13.158C1.5 13.3937 1.60536 13.6198 1.79289 13.7865C1.98043 13.9532 2.23478 14.0469 2.5 14.0469H13.5C13.7652 14.0469 14.0196 13.9532 14.2071 13.7865C14.3946 13.6198 14.5 13.3937 14.5 13.158V10.0469",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "ellipsis-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M3 9C3.55228 9 4 8.55228 4 8C4 7.44772 3.55228 7 3 7C2.44772 7 2 7.44772 2 8C2 8.55228 2.44772 9 3 9Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M8 9C8.55228 9 9 8.55228 9 8C9 7.44772 8.55228 7 8 7C7.44772 7 7 7.44772 7 8C7 8.55228 7.44772 9 8 9Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M13 9C13.5523 9 14 8.55228 14 8C14 7.44772 13.5523 7 13 7C12.4477 7 12 7.44772 12 8C12 8.55228 12.4477 9 13 9Z",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ],
  "warning-triangle-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeLinecap": "round",
      "strokeLinejoin": "round",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M6.87 2.6a1.33 1.33 0 0 1 2.26 0l5.34 9.33A1.33 1.33 0 0 1 13.33 14H2.67a1.33 1.33 0 0 1-1.14-2.07Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M8 6v3m0 2.33h.01",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "shield-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M6.80132 2.14853C7.70663 1.80917 8.70422 1.80919 9.60952 2.14859L14.1296 3.84317V7.11961C14.1296 11.6089 10.7615 13.5975 8.20543 14.5779C5.64931 13.5975 2.28052 11.6089 2.28052 7.11961V3.84317L6.80132 2.14853Z",
          "stroke": "currentColor",
          "strokeLinejoin": "round"
        },
        []
      ]
    ]
  ],
  "gauge-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M3.4041 13.096C2.49514 12.187 1.87614 11.0288 1.62537 9.76798C1.37459 8.50716 1.50331 7.20028 1.99525 6.01261C2.48719 4.82494 3.32025 3.80981 4.3891 3.09557C5.45795 2.38134 6.71458 2.00008 8.0001 2C9.28563 2.00008 10.5423 2.38134 11.6111 3.09557C12.68 3.80981 13.513 4.82494 14.005 6.01261C14.4969 7.20028 14.6256 8.50716 14.3748 9.76798C14.1241 11.0288 13.5051 12.187 12.5961 13.096",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M8 8.49994L11.6114 4.88855",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M8 9.75C8.69036 9.75 9.25 9.19036 9.25 8.5C9.25 7.80964 8.69036 7.25 8 7.25C7.30964 7.25 6.75 7.80964 6.75 8.5C6.75 9.19036 7.30964 9.75 8 9.75Z",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ],
  "database-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M13.1967 5.1869C13.7232 4.77378 14.0003 4.30517 14.0001 3.82819C14.0003 3.3512 13.7232 2.88259 13.1967 2.46947C12.6702 2.05635 11.9128 1.71328 11.0006 1.47475C10.0885 1.23621 9.05371 1.11062 8.00039 1.1106C6.94707 1.11057 5.9123 1.23612 5.00009 1.47461C4.08742 1.71301 3.32948 2.05604 2.80249 2.46919C2.2755 2.88235 1.99805 3.35106 1.99805 3.82819C1.99805 4.30531 2.2755 4.77402 2.80249 5.18718C3.32948 5.60033 4.08742 5.94336 5.00009 6.18176C5.9123 6.42025 6.94707 6.5458 8.00039 6.54578C9.05371 6.54575 10.0885 6.42016 11.0006 6.18163C11.9128 5.94309 12.6702 5.60002 13.1967 5.1869Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M2 3.80371V11.7848",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M14 3.80371V11.7848",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M2 7.81396C2 8.60524 2.63214 9.36411 3.75736 9.92363C4.88258 10.4832 6.4087 10.7975 8 10.7975C9.5913 10.7975 11.1174 10.4832 12.2426 9.92363C13.3679 9.36411 14 8.60524 14 7.81396",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M2 11.7847C2 12.6081 2.63214 13.3977 3.75736 13.98C4.88258 14.5622 6.4087 14.8893 8 14.8893C9.5913 14.8893 11.1174 14.5622 12.2426 13.98C13.3679 13.3977 14 12.6081 14 11.7847",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['data-outline'] (line 93), regular stroke. Changed since 0.2.2-rc.5: redrawn: an ellipse and a stroked body for the cylinder, where 0.2.2-rc.5 drew it as one filled path; the gear is unchanged.
  "data-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "ellipse",
        {
          "cx": "7",
          "cy": "4",
          "rx": "5.5",
          "ry": "2",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M1.5 4V12C1.5 13.1 4 14 7 14H8.5M12.5 4V8M1.5 8C1.5 9.1 4 10 7 10H8.5",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M12.8936 10.0361L13.2061 10.5566C13.2296 10.5959 13.2651 10.6562 13.3027 10.707C13.3469 10.7666 13.4148 10.8431 13.5195 10.9023C13.6244 10.9617 13.725 10.9801 13.7988 10.9873C13.8619 10.9934 13.9318 10.9932 13.9775 10.9932H14.6162L14.8896 11.4502L14.5947 11.9443C14.5698 11.9859 14.5312 12.0483 14.5029 12.1084C14.4781 12.1611 14.4514 12.2312 14.4395 12.3164L14.4326 12.4072L14.4395 12.4971C14.4514 12.5825 14.4781 12.6532 14.5029 12.7061C14.5312 12.7661 14.5689 12.8287 14.5938 12.8701L14.8896 13.3633L14.6162 13.8213H13.9775C13.9318 13.8213 13.8619 13.821 13.7988 13.8271C13.7433 13.8326 13.6728 13.8442 13.5967 13.875L13.5195 13.9121C13.4148 13.9714 13.3469 14.0478 13.3027 14.1074C13.265 14.1583 13.2296 14.2186 13.2061 14.2578L12.8936 14.7783H12.3115L11.999 14.2578C11.9755 14.2186 11.9401 14.1583 11.9023 14.1074C11.8693 14.0628 11.823 14.0083 11.7578 13.959L11.6855 13.9121L11.6074 13.875C11.5316 13.8445 11.4615 13.8325 11.4062 13.8271C11.3432 13.821 11.2733 13.8213 11.2275 13.8213H10.5889L10.3135 13.3633L10.6104 12.8701C10.6352 12.8287 10.6739 12.7661 10.7021 12.7061C10.7352 12.6357 10.7724 12.534 10.7725 12.4072C10.7724 12.2804 10.7352 12.1788 10.7021 12.1084C10.6739 12.0483 10.6353 11.9859 10.6104 11.9443L10.3135 11.4502L10.5889 10.9932H11.2275C11.2733 10.9932 11.3432 10.9934 11.4062 10.9873C11.4801 10.9801 11.5808 10.9616 11.6855 10.9023C11.7903 10.843 11.8582 10.7666 11.9023 10.707C11.94 10.6562 11.9755 10.5959 11.999 10.5566L12.3115 10.0361H12.8936Z",
          "stroke": "currentColor",
          "strokeMiterlimit": "10"
        },
        []
      ]
    ]
  ],
  "search-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M6.58727 11.8586C9.55061 11.8586 11.9529 9.45637 11.9529 6.49304C11.9529 3.5297 9.55061 1.12744 6.58727 1.12744C3.62394 1.12744 1.22168 3.5297 1.22168 6.49304C1.22168 9.45637 3.62394 11.8586 6.58727 11.8586Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M10.2991 10.3933L14.7783 14.8725",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['settings-outline'] (line 33), regular stroke. Changed since 0.2.2-rc.5: viewBox ".5 .5 15 15" where 0.2.2-rc.5 had "0 0 16 16"; the paths are unchanged.
  "settings-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": ".5 .5 15 15",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M8 9.75012C8.9665 9.75012 9.75 8.96662 9.75 8.00012C9.75 7.03362 8.9665 6.25012 8 6.25012C7.0335 6.25012 6.25 7.03362 6.25 8.00012C6.25 8.96662 7.0335 9.75012 8 9.75012Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M13.0107 7.79377C12.9505 7.89401 12.9205 7.94413 12.9205 7.99951C12.9205 8.0549 12.9505 8.10502 13.0106 8.20528L13.9849 9.83006C14.045 9.93029 14.0751 9.9804 14.0751 10.0358C14.0751 10.0911 14.045 10.1413 13.9849 10.2415L13.0037 11.8777C12.9468 11.9726 12.9184 12.0201 12.8725 12.0461C12.8267 12.072 12.7713 12.072 12.6607 12.072H10.6704C10.5598 12.072 10.5045 12.072 10.4586 12.098C10.4128 12.1239 10.3843 12.1714 10.3274 12.2662L9.33825 13.9142C9.28133 14.009 9.25287 14.0564 9.20703 14.0823C9.16118 14.1083 9.10588 14.1083 8.99529 14.1083H7.00486C6.89426 14.1083 6.83896 14.1083 6.79312 14.0823C6.74727 14.0564 6.71881 14.009 6.6619 13.9142L5.67273 12.2662C5.61581 12.1714 5.58735 12.1239 5.54151 12.098C5.49566 12.072 5.44036 12.072 5.32977 12.072H3.33945C3.2288 12.072 3.17347 12.072 3.12761 12.0461C3.08176 12.0201 3.0533 11.9726 2.9964 11.8777L2.0152 10.2415C1.9551 10.1413 1.92505 10.0911 1.92505 10.0358C1.92505 9.9804 1.9551 9.93029 2.0152 9.83006L2.98951 8.20528C3.04963 8.10502 3.07969 8.0549 3.07969 7.99951C3.07968 7.94413 3.04961 7.89401 2.98946 7.79377L2.01529 6.17011C1.95514 6.06987 1.92507 6.01975 1.92507 5.96437C1.92506 5.90899 1.95512 5.85886 2.01524 5.7586L2.9964 4.1224C3.0533 4.0275 3.08176 3.98005 3.12761 3.95408C3.17347 3.92811 3.2288 3.92811 3.33945 3.92811H5.32977C5.44036 3.92811 5.49566 3.92811 5.54151 3.90216C5.58735 3.87621 5.61581 3.82879 5.67273 3.73397L6.6619 2.08599C6.71881 1.99116 6.74727 1.94375 6.79312 1.9178C6.83896 1.89185 6.89426 1.89185 7.00486 1.89185H8.99529C9.10588 1.89185 9.16118 1.89185 9.20703 1.9178C9.25287 1.94375 9.28133 1.99116 9.33825 2.08599L10.3274 3.73397C10.3843 3.82879 10.4128 3.87621 10.4586 3.90216C10.5045 3.92811 10.5598 3.92811 10.6704 3.92811H12.6607C12.7713 3.92811 12.8267 3.92811 12.8725 3.95408C12.9184 3.98005 12.9468 4.0275 13.0037 4.1224L13.9849 5.7586C14.045 5.85886 14.0751 5.90899 14.0751 5.96437C14.0751 6.01975 14.045 6.06987 13.9849 6.17011L13.0107 7.79377Z",
          "stroke": "currentColor",
          "strokeMiterlimit": "10"
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['edit-outline'] (line 55), regular stroke. Changed since 0.2.2-rc.5: the frame is an open stroked path, where 0.2.2-rc.5 drew a filled closed one; the pencil line is unchanged.
  "edit-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M8.85596 2.19971H4.19971C3.09514 2.19971 2.19971 3.09514 2.19971 4.19971V11.8003C2.19971 12.9049 3.09514 13.8003 4.19971 13.8003H11.8003C12.9049 13.8003 13.8003 12.9049 13.8003 11.8003V7.89893",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M7.7849 8.23878L13.888 2.13574",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "trash-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M1.28149 3.88831H14.7187",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M5.41602 3.88833V2.47962C5.41602 2.29282 5.52492 2.11366 5.71876 1.98157C5.9126 1.84948 6.17551 1.77527 6.44964 1.77527H9.55053C9.82466 1.77527 10.0876 1.84948 10.2814 1.98157C10.4753 2.11366 10.5842 2.29282 10.5842 2.47962V3.88833",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M2.57349 3.88831L3.19366 13.2943C3.21937 13.5502 3.33952 13.7872 3.53065 13.9593C3.72178 14.1313 3.97016 14.2259 4.22729 14.2246H11.7728C12.0299 14.2259 12.2783 14.1313 12.4694 13.9593C12.6605 13.7872 12.7807 13.5502 12.8064 13.2943L13.4266 3.88831",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M6.44946 6.98926V11.1238",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M9.55054 6.98926V11.1238",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "play-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M8 14.5C11.5899 14.5 14.5 11.5899 14.5 8C14.5 4.41015 11.5899 1.5 8 1.5C4.41015 1.5 1.5 4.41015 1.5 8C1.5 11.5899 4.41015 14.5 8 14.5Z",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M10.3329 7.91346C10.3996 7.95195 10.3996 8.04818 10.3329 8.08667L6.78304 10.1362C6.71638 10.1747 6.63304 10.1266 6.63304 10.0496L6.63304 5.95055C6.63304 5.87357 6.71638 5.82546 6.78304 5.86395L10.3329 7.91346Z",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "branch-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M1.01503 8.0001L5.6964 8.0001C6.41913 8.0001 6.78049 8.0001 7.12115 7.91951C7.4232 7.84804 7.71233 7.73014 7.97821 7.57C8.27809 7.38939 8.5364 7.13669 9.05303 6.63129L11.3281 4.40564",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M1.01221 7.9999L5.6964 7.9999C6.41913 7.9999 6.78049 7.9999 7.12115 8.08049C7.4232 8.15196 7.71233 8.26986 7.97821 8.43C8.27809 8.61061 8.5364 8.86331 9.05303 9.36871L11.3281 11.5944",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "circle",
        {
          "cx": "12.4502",
          "cy": "3.3079",
          "r": "1.56962",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "circle",
        {
          "cx": "12.4502",
          "cy": "12.6921",
          "r": "1.56962",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "link-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M6.59961 9.40051C6.82779 9.6334 7.10015 9.81842 7.40074 9.94472C7.70132 10.071 8.02409 10.1361 8.35013 10.1361C8.67618 10.1361 8.99894 10.071 9.29953 9.94472C9.60011 9.81842 9.87247 9.6334 10.1007 9.40051L12.9015 6.59967C13.3658 6.13541 13.6266 5.50572 13.6266 4.84915C13.6266 4.19258 13.3658 3.56289 12.9015 3.09863C12.4372 2.63436 11.8075 2.37354 11.151 2.37354C10.4944 2.37354 9.86472 2.63436 9.40045 3.09863L9.05034 3.44873",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M9.40051 6.59959C9.17233 6.3667 8.89997 6.18169 8.59939 6.05538C8.2988 5.92907 7.97603 5.86401 7.64999 5.86401C7.32395 5.86401 7.00118 5.92907 6.70059 6.05538C6.40001 6.18169 6.12765 6.3667 5.89946 6.59959L3.09863 9.40043C2.63436 9.8647 2.37354 10.4944 2.37354 11.151C2.37354 11.8075 2.63436 12.4372 3.09863 12.9015C3.56289 13.3657 4.19258 13.6266 4.84915 13.6266C5.50572 13.6266 6.13541 13.3657 6.59967 12.9015L6.94978 12.5514",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "right-up-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M11.7256 2.77441C12.5538 2.77469 13.2256 3.44616 13.2256 4.27441V10.1416H12.2256V4.27441C12.2256 3.99844 12.0015 3.77469 11.7256 3.77441H5.7207V2.77441H11.7256Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M2.77441 13.2255L12.3756 3.62427",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "paperclip-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M12.75 4.5V9.5C12.75 10.7598 12.2496 11.968 11.3588 12.8588C10.468 13.7496 9.25978 14.25 8 14.25C6.74022 14.25 5.53204 13.7496 4.64124 12.8588C3.75045 11.968 3.25 10.7598 3.25 9.5V5C3.25 4.13805 3.59241 3.3114 4.2019 2.7019C4.8114 2.09241 5.63805 1.75 6.5 1.75C7.36195 1.75 8.1886 2.09241 8.7981 2.7019C9.40759 3.3114 9.75 4.13805 9.75 5V9.5C9.75 9.96413 9.56563 10.4092 9.23744 10.7374C8.90925 11.0656 8.46413 11.25 8 11.25C7.53587 11.25 7.09075 11.0656 6.76256 10.7374C6.43437 10.4092 6.25 9.96413 6.25 9.5V5.5",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "reference-session": [
    "svg",
    {
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M5 6.75H11",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M5 9H8",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M2.37067 11.2497C1.5872 9.89252 1.32042 8.29798 1.61945 6.7597C1.91847 5.22141 2.76317 3.84293 3.99801 2.87809C5.23285 1.91325 6.7747 1.427 8.33964 1.50888C9.90458 1.59076 11.3873 2.23526 12.5147 3.32369C13.6422 4.41232 14.3384 5.8717 14.4751 7.43304C14.6118 8.99438 14.1797 10.5525 13.2585 11.8205C12.3372 13.0885 10.9889 13.9809 9.4617 14.3334C8.18666 14.6277 6.8587 14.529 5.64964 14.0601C5.17095 13.8745 4.76937 13.4929 4.26509 13.3963C3.67389 13.2832 2.95232 13.5595 2.0377 14.3334",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "reference-file": [
    "svg",
    {
      "viewBox": "0 0 16 16",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M4.9375 5.90295H11.0625",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M4.9375 9.02991H8.27841",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M12.5 1.32617C13.3039 1.32617 14 1.95171 14 2.77637V13.2246C13.9996 14.0489 13.3036 14.6738 12.5 14.6738H3.5C2.69637 14.6738 2.00042 14.0489 2 13.2246V2.77637C2 1.95171 2.69613 1.32617 3.5 1.32617H12.5ZM3.5 2.32617C3.1993 2.32617 3 2.55186 3 2.77637V13.2246C3.00044 13.4489 3.19963 13.6738 3.5 13.6738H12.5C12.8004 13.6738 12.9996 13.4489 13 13.2246V2.77637C13 2.55186 12.8007 2.32617 12.5 2.32617H3.5Z",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ],
  "file-image": [
    "svg",
    {
      "viewBox": "0 0 28 28",
      "fill": "none"
    },
    [
      [
        "path",
        {
          "d": "M8.48924 28H19.5108C21.6479 28 22.7165 28 23.5594 27.6509C24.6833 27.1853 25.5762 26.2924 26.0417 25.1685C26.3909 24.3256 26.3909 23.257 26.3909 21.1199V8.79443C26.3909 8.32877 26.3909 8.09593 26.3471 7.87507C26.2887 7.58058 26.173 7.30042 26.0067 7.05048C25.882 6.86303 25.7177 6.69799 25.3893 6.36792L20.0611 1.01354C19.7304 0.681235 19.5651 0.515081 19.3769 0.38885C19.126 0.220541 18.8443 0.103463 18.5481 0.0443412C18.3259 0 18.0915 0 17.6226 0H8.48924C6.35209 0 5.28351 0 4.4406 0.349145C3.31672 0.814671 2.4238 1.70759 1.95828 2.83147C1.60913 3.67438 1.60913 4.74296 1.60913 6.88011V21.1199C1.60913 23.257 1.60913 24.3256 1.95828 25.1685C2.4238 26.2924 3.31672 27.1853 4.4406 27.6509C5.28351 28 6.35209 28 8.48924 28Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M26.3909 7.37445L19.0525 0V3.77445C19.0525 4.89271 19.0525 5.45184 19.2352 5.89289C19.4788 6.48096 19.946 6.94818 20.5341 7.19176C20.9751 7.37445 21.5342 7.37445 22.6525 7.37445H26.3909Z",
          "fill": "var(--dsw-alias-bg-base)",
          "fillOpacity": ".7"
        },
        []
      ],
      [
        "g",
        {
          "color": "var(--dsw-alias-bg-base)",
          "data-file-type-mark": true,
          "transform": "translate(14 16) scale(1.12) translate(-14 -16)"
        },
        [
          [
            "path",
            {
              "d": "M10.4212 15.9204C10.5756 15.6558 10.9579 15.6558 11.1123 15.9204L13.6493 20.2696C13.8048 20.5362 13.6125 20.8711 13.3037 20.8711H8.22974C7.92102 20.8711 7.72868 20.5362 7.88423 20.2696L10.4212 15.9204Z",
              "fill": "currentColor"
            },
            []
          ],
          [
            "path",
            {
              "d": "M15.4981 13.186C15.6505 12.9117 16.0451 12.9117 16.1975 13.186L20.1368 20.2769C20.2849 20.5435 20.0922 20.8711 19.7872 20.8711H11.9084C11.6034 20.8711 11.4107 20.5435 11.5588 20.2769L15.4981 13.186Z",
              "fill": "currentColor"
            },
            []
          ],
          [
            "path",
            {
              "d": "M11.8603 11.3997C11.8603 12.286 11.1418 13.0045 10.2555 13.0045C9.36924 13.0045 8.65076 12.286 8.65076 11.3997C8.65076 10.5134 9.36924 9.79492 10.2555 9.79492C11.1418 9.79492 11.8603 10.5134 11.8603 11.3997Z",
              "fill": "currentColor"
            },
            []
          ]
        ]
      ]
    ]
  ],
  "file-code": [
    "svg",
    {
      "viewBox": "0 0 28 28",
      "fill": "none"
    },
    [
      [
        "path",
        {
          "d": "M8.48924 28H19.5108C21.6479 28 22.7165 28 23.5594 27.6509C24.6833 27.1853 25.5762 26.2924 26.0417 25.1685C26.3909 24.3256 26.3909 23.257 26.3909 21.1199V8.79443C26.3909 8.32877 26.3909 8.09593 26.3471 7.87507C26.2887 7.58058 26.173 7.30042 26.0067 7.05048C25.882 6.86303 25.7177 6.69799 25.3893 6.36792L20.0611 1.01354C19.7304 0.681235 19.5651 0.515081 19.3769 0.38885C19.126 0.220541 18.8443 0.103463 18.5481 0.0443412C18.3259 0 18.0915 0 17.6226 0H8.48924C6.35209 0 5.28351 0 4.4406 0.349145C3.31672 0.814671 2.4238 1.70759 1.95828 2.83147C1.60913 3.67438 1.60913 4.74296 1.60913 6.88011V21.1199C1.60913 23.257 1.60913 24.3256 1.95828 25.1685C2.4238 26.2924 3.31672 27.1853 4.4406 27.6509C5.28351 28 6.35209 28 8.48924 28Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M26.3909 7.37445L19.0525 0V3.77445C19.0525 4.89271 19.0525 5.45184 19.2352 5.89289C19.4788 6.48096 19.946 6.94818 20.5341 7.19176C20.9751 7.37445 21.5342 7.37445 22.6525 7.37445H26.3909Z",
          "fill": "var(--dsw-alias-bg-base)",
          "fillOpacity": ".7"
        },
        []
      ],
      [
        "g",
        {
          "color": "var(--dsw-alias-bg-base)",
          "data-file-type-mark": true
        },
        [
          [
            "path",
            {
              "d": "M10.0053 13.126L7.0236 16.3788C6.96052 16.4476 6.96052 16.5532 7.0236 16.622L10.0053 19.8748",
              "stroke": "currentColor",
              "strokeWidth": "1.35"
            },
            []
          ],
          [
            "path",
            {
              "d": "M17.9941 13.126L20.9759 16.3788C21.039 16.4476 21.039 16.5532 20.9759 16.622L17.9941 19.8748",
              "stroke": "currentColor",
              "strokeWidth": "1.35"
            },
            []
          ],
          [
            "path",
            {
              "d": "M15.2652 12.957L12.7344 20.0433",
              "stroke": "currentColor",
              "strokeWidth": "1.35"
            },
            []
          ]
        ]
      ]
    ]
  ],
  "fish-logo": [
    "svg",
    {
      "viewBox": "0 0 23.16 17.04",
      "fill": "none"
    },
    [
      [
        "path",
        {
          "d": "M22.9168 1.43018C22.6713 1.31018 22.5658 1.53918 22.4223 1.65519C22.3733 1.69269 22.3318 1.74169 22.2903 1.78669C21.9317 2.1697 21.5127 2.42121 20.9657 2.39121C20.1657 2.34621 19.4827 2.59771 18.8787 3.20973C18.7502 2.45521 18.3236 2.0047 17.6746 1.71569C17.3351 1.56568 16.9916 1.41518 16.7536 1.08867C16.5876 0.856163 16.5421 0.597155 16.4591 0.341647C16.4061 0.187643 16.3536 0.0301382 16.1761 0.00363739C15.9836 -0.0263635 15.9081 0.135141 15.8326 0.270145C15.5306 0.822162 15.4136 1.43018 15.4251 2.0462C15.4516 3.43174 16.0366 4.53527 17.1991 5.3203C17.3311 5.4103 17.3651 5.5003 17.3236 5.63181C17.2441 5.90231 17.1501 6.16482 17.0671 6.43533C17.0141 6.60784 16.9351 6.64584 16.7501 6.57033C16.1121 6.30383 15.5611 5.90931 15.074 5.4328C14.2475 4.63328 13.5 3.75075 12.568 3.05973C12.349 2.89822 12.13 2.74822 11.9034 2.60522C10.9524 1.68169 12.028 0.923165 12.277 0.833162C12.5375 0.739159 12.3675 0.41615 11.5259 0.42015C10.6844 0.42365 9.91439 0.705658 8.93286 1.08117C8.78935 1.13767 8.63835 1.17867 8.48384 1.21267C7.59332 1.04367 6.66829 1.00617 5.70226 1.11517C3.88321 1.31768 2.43016 2.1777 1.36213 3.64575C0.0790928 5.4103 -0.222916 7.41536 0.146595 9.50642C0.535106 11.7105 1.66014 13.535 3.38869 14.9616C5.18125 16.4406 7.24581 17.1657 9.60138 17.0266C11.0319 16.9441 12.6245 16.7526 14.421 15.2321C14.874 15.4576 15.3496 15.5476 16.1381 15.6151C16.7456 15.6716 17.3306 15.5851 17.7836 15.4911C18.4931 15.3411 18.4441 14.6841 18.1876 14.5636C16.1081 13.595 16.5646 13.9891 16.1496 13.67C17.2061 12.42 18.8202 10.1979 19.3182 7.17235C19.3672 6.83834 19.4297 6.36783 19.4222 6.09732C19.4182 5.93231 19.4562 5.86831 19.6447 5.84931C20.1657 5.78931 20.6712 5.64681 21.1357 5.3913C22.4833 4.65528 23.0268 3.44624 23.1548 1.9972C23.1738 1.77569 23.1508 1.54668 22.9168 1.43018ZM11.1749 14.4736C9.15936 12.889 8.18184 12.3675 7.77832 12.39C7.40081 12.4125 7.46881 12.8445 7.55182 13.126C7.63882 13.404 7.75182 13.5955 7.91033 13.8396C8.01983 14.0011 8.09533 14.2411 7.80083 14.4216C7.15181 14.8231 6.02327 14.2866 5.97027 14.2601C4.65673 13.4865 3.5587 12.4655 2.78467 11.069C2.03715 9.72493 1.60314 8.28289 1.53164 6.74384C1.51264 6.37233 1.62214 6.24082 1.99215 6.17332C2.47916 6.08332 2.98118 6.06432 3.46769 6.13582C5.52476 6.43633 7.27581 7.35586 8.74385 8.8129C9.58188 9.64243 10.2159 10.634 10.8689 11.6025C11.5634 12.631 12.3105 13.611 13.262 14.4146C13.598 14.6961 13.866 14.9101 14.1225 15.0681C13.349 15.1546 12.058 15.1731 11.1749 14.4746L11.1749 14.4736ZM12.141 8.25988C12.141 8.09488 12.273 7.96338 12.439 7.96338C12.4765 7.96338 12.5105 7.97088 12.541 7.98188C12.5825 7.99688 12.6205 8.01938 12.6505 8.05338C12.7035 8.10588 12.7335 8.18088 12.7335 8.25988C12.7335 8.42489 12.6015 8.55639 12.4355 8.55639C12.2695 8.55639 12.141 8.42489 12.141 8.25988ZM15.1415 9.79893C14.949 9.87793 14.7565 9.94544 14.5715 9.95294C14.2845 9.96794 13.9715 9.85143 13.8015 9.70893C13.5375 9.48742 13.3485 9.36342 13.2695 8.97691C13.2355 8.8119 13.2545 8.55639 13.2845 8.40989C13.3525 8.09438 13.277 7.89187 13.0545 7.70787C12.8735 7.55786 12.643 7.51636 12.39 7.51636C12.2955 7.51636 12.209 7.47486 12.1445 7.44136C12.039 7.38886 11.9519 7.25735 12.035 7.09585C12.0615 7.04335 12.19 6.91584 12.22 6.89334C12.5635 6.69784 12.9595 6.76184 13.326 6.90834C13.6655 7.04735 13.9225 7.30236 14.292 7.66287C14.6695 8.09838 14.7375 8.21838 14.9525 8.54539C15.1225 8.8009 15.277 9.06341 15.3831 9.36392C15.4471 9.55142 15.3641 9.70493 15.1415 9.79893Z",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ],
  // COPY: installed @deepseek-ai/dsh-client-ui-chat 0.3.0-rc.1, chat/RunningWhaleTail.tsx:4 (REST_PATH): the whale tail at rest of
  // the app's own running line, drawn wherever its animated picture is not played. The app fixes the stroke at 1, so
  // there is no $stroke to scale here.
  "whale-tail-at-rest": [
    "svg",
    {
      "viewBox": "0 0 16 16",
      "fill": "none"
    },
    [
      [
        "path",
        {
          "d": "M8.844 13.742C8.967 12.328 8.45 10.4 8.45 9.65C8.45 8.94 8.88 8.43 9.6 8.43C11.285 8.43 12.106 8.281 12.685 8.104C13.71 7.791 14.585 6.768 15.055 5.945C15.137 5.803 14.99 5.641 14.829 5.671C13.829 5.86 12.828 5.376 11.827 4.978C10.659 4.514 9.491 4.707 8.935 4.876C8.805 4.915 8.658 4.819 8.636 4.686C8.468 3.643 7.405 2.615 5.498 2.238C4.54 2.048 3.748 1.574 3.347 1.202C3.252 1.113 3.088 1.125 3.03 1.242C2.628 2.059 2.168 3.82 5.248 6.115C5.82 6.494 6.31 6.785 6.574 7.637C6.72 8.104 6.157 9.168 6.061 9.368C5.157 11.27 5.089 12.19 4.926 13.742",
          "stroke": "currentColor",
          "strokeWidth": 1
        },
        []
      ]
    ]
  ],
  // COPY: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, icons/artwork.ts ICON_ARTWORK['skill-outline'] (line 105), regular stroke. Changed since 0.2.2-rc.5: viewBox "-.25 -.25 17 17" where 0.2.2-rc.5 had "0 0 17 17"; the paths are unchanged.
  "skill-outline": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "-.25 -.25 17 17",
      "fill": "none",
      "strokeWidth": "$stroke"
    },
    [
      [
        "path",
        {
          "d": "M4.57788 5.77124H10.7029",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M4.57788 8.89819H7.91879",
          "stroke": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M12.1404 1.19446C12.9442 1.19446 13.6404 1.81999 13.6404 2.64465V8.89856H12.6404V2.64465C12.6404 2.42015 12.4411 2.19446 12.1404 2.19446H3.14038C2.83968 2.19446 2.64038 2.42015 2.64038 2.64465V13.0929C2.64082 13.3172 2.84001 13.5421 3.14038 13.5421H8.88159V14.5421H3.14038C2.33675 14.5421 1.6408 13.9172 1.64038 13.0929V2.64465C1.64038 1.81999 2.33651 1.19446 3.14038 1.19446H12.1404Z",
          "fill": "currentColor"
        },
        []
      ],
      [
        "path",
        {
          "d": "M12.0051 15.1056C12.0051 13.6395 10.8166 12.451 9.35059 12.451C10.8166 12.451 12.0051 11.2626 12.0051 9.79651C12.0051 11.2626 13.1936 12.451 14.6597 12.451C13.1936 12.451 12.0051 13.6395 12.0051 15.1056Z",
          "stroke": "currentColor"
        },
        []
      ]
    ]
  ],
  "bolt-fill": [
    "svg",
    {
      "xmlns": "http://www.w3.org/2000/svg",
      "viewBox": "0 0 15 15",
      "fill": "none"
    },
    [
      [
        "path",
        {
          "d": "M8.15623 0.136828C8.29885 0.0017736 8.5108 -0.038992 8.69627 0.0401498C8.90813 0.130807 9.03093 0.354826 8.99314 0.582135L8.08983 6.00004H12.4999C12.6893 6.00004 12.8625 6.10703 12.9472 6.2764C13.0318 6.44567 13.0137 6.64836 12.9003 6.79983L6.90039 14.7997C6.76218 14.984 6.51554 15.0503 6.30372 14.9599C6.09185 14.8692 5.96904 14.6452 6.00685 14.4179L6.91016 9H2.50005C2.31067 9 2.13749 8.89303 2.05279 8.72364C1.96818 8.55437 1.98625 8.35167 2.09967 8.20021L8.09959 0.200304L8.15623 0.136828ZM3.50004 8.00001H7.49999C7.64696 8.00001 7.78682 8.06464 7.88182 8.17677C7.9767 8.28885 8.01724 8.43718 7.99315 8.58204L7.33007 12.5586L11.4999 7.00003H7.49999C7.35302 7.00003 7.21316 6.93541 7.11816 6.82327C7.02329 6.71118 6.98274 6.56286 7.00683 6.418L7.66894 2.44051L3.50004 8.00001Z",
          "fill": "currentColor"
        },
        []
      ]
    ]
  ]
});

export const NATIVE_ICON_SOURCES = freeze({
  "queue": {"key": "queue-outline", "symbol": "IconQueueOutlineRegular / ICON_SYMBOLS[queue-outline]", "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['queue-outline']", "line": 98, "note": "Native QueueDock lead; the app draws it at 14 (ICON_ARTWORK.size), regular stroke 1 / medium 1.3."},
  "read": {"key": "browse-outline", "symbol": "ICON_SYMBOLS[dsw-icon-browse-outline-regular]", "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['browse-outline']", "line": 59},
  "terminal": {"key": "api-outline", "symbol": "ICON_SYMBOLS[dsw-icon-api-outline-regular]", "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['api-outline']", "line": 83},
  "new-session": {"key": "new-chat-outline", "symbol": "IconNewChatOutlineRegular (ZR)", "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['new-chat-outline'], regular stroke 1", "line": 28, "note": "The app's own mark for starting a conversation: its window-chrome New Session control, its Sidebar's new-session row and the workspace row's new-session control all draw it."},
  // What the host of a Session is using, one mark for each: the app has no glyph for a processor, a memory or a disk, so each item takes the app's own mark whose meaning is nearest — its activity
  // pill's gauge for the processor's use, its stack of layers for the memory, and its usage pill's database for the disk.
  "host-cpu": {"key": "gauge-outline", "symbol": "ICON_SYMBOLS[dsw-icon-gauge-outline-regular] (IconGaugeOutlineRegular)", "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts:96 (gauge-outline); drawn by the app's StatsPills", "line": 96},
  "host-memory": {"key": "layers-outline", "symbol": "ICON_SYMBOLS[dsw-icon-layers-outline-regular] (IconLayersOutlineRegular)", "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts:26 (layers-outline)", "line": 26},
  "host-disk": {"key": "database-outline", "symbol": "ICON_SYMBOLS[dsw-icon-database-outline-regular] (IconDatabaseOutlineRegular)", "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts:94 (database-outline); drawn by the app's StatsPills", "line": 94},
  "composer-add": {"key": "plus-outline", "symbol": "IconPlusOutlineMedium", "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['plus-outline']", "line": 36, "note": "InputBar plus uses weight medium (1.3)."},
  "attachment-remove": {"key": "close-fill", "symbol": "IconCloseFillRegular", "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['close-fill']", "line": 45},
  "composer-send": {"key": "composer-send", "symbol": "InputBar send SVG", "compiled": "@deepseek-ai/dsh-client-ui-conversation src/client/skeleton/InputBar.tsx", "line": 593},
  "composer-stop": {"key": "composer-stop", "symbol": "InputBar stop SVG", "compiled": "@deepseek-ai/dsh-client-ui-conversation src/client/skeleton/InputBar.tsx", "line": 563},
  "composer-sending": {"key": "composer-sending", "symbol": "InputBar sendingSpinner SVG", "compiled": "@deepseek-ai/dsh-client-ui-conversation src/client/skeleton/InputBar.tsx", "line": 586},
  "send": {
    "key": "send-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-send-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['send-outline']",
    "line": 97
  },
  "stop": {
    "key": "stop-fill",
    "symbol": "ICON_SYMBOLS[dsw-icon-stop-fill-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['stop-fill']",
    "line": 72
  },
  "spinner": {
    "key": "loading-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-loading-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['loading-outline']",
    "line": 74
  },
  "add": {
    "key": "plus-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-plus-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['plus-outline']",
    "line": 36
  },
  "plus": {
    "key": "plus-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-plus-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['plus-outline']",
    "line": 36
  },
  "close": {
    "key": "close-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-close-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['close-outline']",
    "line": 44
  },
  "remove": {
    "key": "close-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-close-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['close-outline']",
    "line": 44
  },
  "chevron-down": {
    "key": "chevron-down-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-chevron-down-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['chevron-down-outline']",
    "line": 39
  },
  "chevron-right": {
    "key": "chevron-right-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-chevron-right-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['chevron-right-outline']",
    "line": 41
  },
  "chevron-up": {
    "key": "chevron-up-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-chevron-up-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['chevron-up-outline']",
    "line": 43
  },
  "chevron-left": {
    "key": "chevron-left-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-chevron-left-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['chevron-left-outline']",
    "line": 40
  },
  "folder": {
    "key": "folder-close",
    "symbol": "ICON_SYMBOLS[dsw-icon-folder-close-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['folder-close']",
    "line": 88
  },
  "folder-open": {
    "key": "folder-open",
    "symbol": "ICON_SYMBOLS[dsw-icon-folder-open-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['folder-open']",
    "line": 87
  },
  "sidebar": {
    "key": "panel-left-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-panel-left-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['panel-left-outline']",
    "line": 34
  },
  "code": {
    "key": "code-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-code-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['code-outline']",
    "line": 81
  },
  "copy": {
    "key": "copy-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-copy-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['copy-outline']",
    "line": 47
  },
  "check": {
    "key": "check-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-check-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['check-outline']",
    "line": 37
  },
  "wrap": {
    "key": "wrap-fill",
    "symbol": "ICON_SYMBOLS[dsw-icon-wrap-fill-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['wrap-fill']",
    "line": 113
  },
  "nowrap": {
    "key": "nowrap-fill",
    "symbol": "ICON_SYMBOLS[dsw-icon-nowrap-fill-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['nowrap-fill']",
    "line": 112
  },
  "tool": {
    "key": "sparkle",
    "symbol": "ICON_SYMBOLS[dsw-icon-sparkle-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['sparkle']",
    "line": 103
  },
  "agent": {
    "key": "agent-preset-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-agent-preset-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['agent-preset-outline']",
    "line": 57
  },
  "subagent": {
    "key": "users-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-users-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['users-outline']",
    "line": 70
  },
  "state-check": {
    "key": "check-circle-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-check-circle-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['check-circle-outline']",
    "line": 118
  },
  "process": {
    "key": "checklist-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-checklist-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['checklist-outline']",
    "line": 99,
    "note": "Step-list shape for process groups; not the hash-shaped code icon or a completion indicator."
  },
  "plan": {
    "key": "plan-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-plan-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['plan-outline']",
    "line": 115
  },
  "native": {
    "key": "context-injection-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-context-injection-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['context-injection-outline']",
    "line": 60
  },
  "source": {
    "key": "context-injection-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-context-injection-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['context-injection-outline']",
    "line": 60
  },
  "thought": {
    "key": "think-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-think-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['think-outline']",
    "line": 56
  },
  "lightbulb": {
    "key": "think-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-think-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['think-outline']",
    "line": 56
  },
  "clock": {
    "key": "clock-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-clock-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['clock-outline']",
    "line": 95
  },
  "pause": {
    "key": "pause-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-pause-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['pause-outline']",
    "line": 78
  },
  "refresh": {
    "key": "refresh-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-refresh-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['refresh-outline']",
    "line": 48
  },
  "upload": {
    "key": "upload-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-upload-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['upload-outline']",
    "line": 76
  },
  "download": {
    "key": "download-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-download-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['download-outline']",
    "line": 75
  },
  "more": {
    "key": "ellipsis-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-ellipsis-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['ellipsis-outline']",
    "line": 35
  },
  "warning": {
    "key": "warning-triangle-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-warning-triangle-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['warning-triangle-outline']",
    "line": 67
  },
  "shield": {
    "key": "shield-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-shield-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['shield-outline']",
    "line": 117
  },
  "permission": {
    "key": "shield-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-shield-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['shield-outline']",
    "line": 117
  },
  "activity": {
    "key": "gauge-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-gauge-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['gauge-outline']",
    "line": 96
  },
  "usage": {
    "key": "database-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-database-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['database-outline']",
    "line": 94
  },
  "stats": {
    "key": "data-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-data-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['data-outline']",
    "line": 93
  },
  "search": {
    "key": "search-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-search-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['search-outline']",
    "line": 29
  },
  "settings": {
    "key": "settings-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-settings-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['settings-outline']",
    "line": 33
  },
  "edit": {
    "key": "edit-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-edit-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['edit-outline']",
    "line": 55
  },
  "trash": {
    "key": "trash-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-trash-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['trash-outline']",
    "line": 64
  },
  "play": {
    "key": "play-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-play-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['play-outline']",
    "line": 77
  },
  "branch": {
    "key": "branch-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-branch-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['branch-outline']",
    "line": 38
  },
  "link": {
    "key": "link-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-link-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['link-outline']",
    "line": 61
  },
  "external-link": {
    "key": "right-up-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-right-up-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['right-up-outline']",
    "line": 62
  },
  "paperclip": {
    "key": "paperclip-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-paperclip-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['paperclip-outline']",
    "line": 73
  },
  "message": {
    "key": "reference-session",
    "symbol": "ReferenceIconRegular(kind=session) / ChatLinesOutlineArtwork",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/shared-artwork.tsx ChatLinesOutlineArtwork (ReferenceIconRegular, kind session)",
    "line": 14
  },
  "file": {
    "key": "reference-file",
    "symbol": "ReferenceIconRegular(kind=file) / BrowseOutlineArtwork",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/shared-artwork.tsx BrowseOutlineArtwork (ReferenceIconRegular, kind file)",
    "line": 54
  },
  "image": {
    "key": "file-image",
    "symbol": "FileTypeIcon(kind=image)",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/FileTypeIcon.tsx glyph(image)",
    "line": 224,
    "note": "Geometry copied; neutral sheet-mark colors mapped to --dsw-alias-bg-base rather than private static tokens."
  },
  "file-code": {
    "key": "file-code",
    "symbol": "FileTypeIcon(kind=code)",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/FileTypeIcon.tsx glyph(code)",
    "line": 203,
    "note": "Geometry copied; neutral sheet-mark colors mapped to --dsw-alias-bg-base rather than private static tokens."
  },
  "running": {
    "key": "fish-logo",
    "symbol": "FishLogo / FISH_LOGO_PATH",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/FishLogo.tsx FISH_LOGO_PATH",
    "line": 7,
    "note": "Static native brand mark, not the animated Chat APNG."
  },
  "running-tail": {
    "key": "whale-tail-at-rest",
    "symbol": "RunningWhaleTail REST_PATH",
    "compiled": "@deepseek-ai/dsh-client-ui-chat src/client/chat/RunningWhaleTail.tsx",
    "line": 4,
    "note": "The tail at rest of the app's own running line (the same release's @deepseek-ai/dsh-client-ui-chat), drawn wherever its animated picture is not played."
  },
  "skill": {
    "key": "skill-outline",
    "symbol": "ICON_SYMBOLS[dsw-icon-skill-outline-regular]",
    "compiled": "@deepseek-ai/dsh-client-ui-primitives src/client/icons/artwork.ts ICON_ARTWORK['skill-outline']",
    "line": 105
  },
  "command": {
    "key": "bolt-fill",
    "symbol": "RxLightningBolt",
    "compiled": "@radix-ui/react-icons 1.3.2",
    "line": 0,
    "note": "NOT a DSH glyph. The one open-source icon in this table: Radix Icons' lightning bolt, MIT, Copyright (c) 2022 WorkOS (https://github.com/radix-ui/icons), reproduced in THIRD_PARTY_NOTICES.md. Path data is verbatim; it is a 15x15 fill, so there is no $stroke to scale. It marks the slash menu's command section, where DSH ships no glyph of its own."
  }
});

/** No silent shape substitution: unsupported roles must be chosen explicitly. */
export const NATIVE_ICON_FALLBACKS = Object.freeze({});

function renderNode(node, prefix, stroke, rootProps, index = 0) {
  const [tag, attributes, children] = node;
  const props = {};
  for (const [key, raw] of Object.entries(attributes)) {
    let value = raw === '$stroke' ? stroke : raw;
    if (key === 'id') value = prefix + value;
    else if (typeof value === 'string') {
      value = value.replace(/url\(#([^)]*)\)/g, (_, id) => 'url(#' + prefix + id + ')');
      if ((key === 'href' || key === 'xlinkHref') && value.startsWith('#')) value = '#' + prefix + value.slice(1);
    }
    props[key] = value;
  }
  return React.createElement(tag, { ...props, key: index, ...rootProps },
    ...children.map((child, childIndex) => renderNode(child, prefix, stroke, undefined, childIndex)));
}

/** Native SVG shape with local rendering; size is the icon height except FishLogo. */
export function NativeIcon({ name, size = 16, weight = 'regular', ...props }) {
  const instanceId = React.useId();
  const entry = NATIVE_ICON_SOURCES[name];
  const node = NATIVE_ICON_DATA[entry?.key ?? name];
  if (!node) throw new Error('Unknown native icon: ' + String(name));
  const [, , width, height] = node[1].viewBox.split(/\s+/).map(Number);
  const brand = entry?.key === 'fish-logo' || name === 'fish-logo';
  const dimensions = brand ? { width: size, height: size * height / width } : { width: size * width / height, height: size };
  return renderNode(node, 'rssh-icon-' + instanceId.replace(/[^a-zA-Z0-9_-]/g, '') + '-',
    weight === 'medium' ? 1.3 : 1, { ...dimensions, 'aria-hidden': true, focusable: false, ...props });
}
