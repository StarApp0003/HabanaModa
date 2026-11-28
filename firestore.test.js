const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const BUYER_UID = "buyer_camila_123";
const SELLER_UID = "seller_mateo_456";
const OTHER_UID = "other_user_789";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

function pastDate(msOffset = 2000) {
  return new Date(Date.now() - msOffset);
}

function validSellerProfile(uid = SELLER_UID) {
  const now = pastDate(5000);
  return {
    userId: uid,
    displayName: "Mateo Rodríguez",
    accountType: "SELLER",
    shopName: "Boutique El Malecón",
    whatsappPhone: "+5355551234",
    province: "La Habana",
    preferredCurrency: "CUP",
    exchangeRateCupPerUsd: 320,
    createdAt: now,
    updatedAt: now,
  };
}

function validBuyerProfile(uid = BUYER_UID) {
  const now = pastDate(5000);
  return {
    userId: uid,
    displayName: "Camila Pérez",
    accountType: "BUYER",
    shopName: "",
    whatsappPhone: "",
    province: "Santiago de Cuba",
    preferredCurrency: "USD",
    exchangeRateCupPerUsd: 320,
    createdAt: now,
    updatedAt: now,
  };
}

function validProductPayload(sellerId = SELLER_UID) {
  const now = pastDate(5000);
  return {
    sellerId,
    sellerName: "Boutique El Malecón",
    sellerWhatsapp: "+5355551234",
    sellerProvince: "La Habana",
    title: "Vestido Midi Lino Coral",
    description: "Fresco para el verano cubano.",
    category: "MUJER",
    priceUsd: 24.0,
    priceCup: 7680,
    discountPercent: 20,
    sizes: ["S", "M", "L"],
    imageUrl: "preset://dress",
    stock: 10,
    active: true,
    createdAt: now,
    updatedAt: now,
  };
}

test("Unauthenticated user: cannot read or write any collection", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("products").where("active", "==", true).get());
  await assertFails(unauthDb.collection("users").doc(BUYER_UID).set(validBuyerProfile()));
  await assertFails(unauthDb.collection("products").doc("prod_1").set(validProductPayload()));
});

test("User registration & profile updates: valid BUYER and SELLER succeed; invalid/cross-user/ghost fields fail", async () => {
  const buyerDb = testEnv.authenticatedContext(BUYER_UID).firestore();
  const sellerDb = testEnv.authenticatedContext(SELLER_UID).firestore();

  // Valid BUYER create
  await assertSucceeds(buyerDb.collection("users").doc(BUYER_UID).set(validBuyerProfile()));

  // Valid SELLER create
  await assertSucceeds(sellerDb.collection("users").doc(SELLER_UID).set(validSellerProfile()));

  // SELLER without shopName must fail
  await assertFails(
    testEnv.authenticatedContext(OTHER_UID).firestore().collection("users").doc(OTHER_UID).set({
      ...validSellerProfile(OTHER_UID),
      shopName: "",
    })
  );

  // Ghost field / @DocumentId 'id' injection must fail
  await assertFails(
    testEnv.authenticatedContext(OTHER_UID).firestore().collection("users").doc(OTHER_UID).set({
      ...validBuyerProfile(OTHER_UID),
      isAdmin: true,
    })
  );

  // Cross-user read & write must fail
  await assertFails(buyerDb.collection("users").doc(SELLER_UID).get());
  await assertFails(
    buyerDb.collection("users").doc(SELLER_UID).update({ displayName: "Hijack" })
  );

  // Valid partial currency preference update preserving createdAt succeeds
  await assertSucceeds(
    buyerDb.collection("users").doc(BUYER_UID).update({
      preferredCurrency: "CUP",
      exchangeRateCupPerUsd: 330,
      updatedAt: pastDate(1000),
    })
  );

  // Tampering createdAt on update fails
  await assertFails(
    buyerDb.collection("users").doc(BUYER_UID).update({
      createdAt: pastDate(500),
      updatedAt: pastDate(500),
    })
  );
});

test("Products: only SELLER can create; filtered queries succeed; unfiltered queries fail; cross-seller edit fails", async () => {
  const buyerDb = testEnv.authenticatedContext(BUYER_UID).firestore();
  const sellerDb = testEnv.authenticatedContext(SELLER_UID).firestore();

  await assertSucceeds(buyerDb.collection("users").doc(BUYER_UID).set(validBuyerProfile()));
  await assertSucceeds(sellerDb.collection("users").doc(SELLER_UID).set(validSellerProfile()));

  // Buyer cannot publish a product
  await assertFails(
    buyerDb.collection("products").doc("prod_buyer").set(validProductPayload(BUYER_UID))
  );

  // Seller can publish a product (and update it)
  await assertSucceeds(
    sellerDb.collection("products").doc("prod_1").set(validProductPayload(SELLER_UID))
  );
  await assertSucceeds(
    sellerDb.collection("products").doc("prod_1").update({
      priceUsd: 22.5,
      priceCup: 7200,
      updatedAt: pastDate(1000),
    })
  );

  // Reject product create with redundant 'id' field
  await assertFails(
    sellerDb.collection("products").doc("prod_2").set({
      id: "prod_2",
      ...validProductPayload(SELLER_UID),
    })
  );

  // Reject future timestamp
  await assertFails(
    sellerDb.collection("products").doc("prod_future").set({
      ...validProductPayload(SELLER_UID),
      createdAt: new Date(Date.now() + 60000),
      updatedAt: new Date(Date.now() + 60000),
    })
  );

  // Buyer cannot modify or delete Seller's product
  await assertFails(
    buyerDb.collection("products").doc("prod_1").update({
      title: "Hacked",
      updatedAt: pastDate(500),
    })
  );
  await assertFails(buyerDb.collection("products").doc("prod_1").delete());

  // Filtered Kotlin queries succeed
  await assertSucceeds(buyerDb.collection("products").where("active", "==", true).get());
  await assertSucceeds(sellerDb.collection("products").where("sellerId", "==", SELLER_UID).get());

  // Unfiltered list query on top-level products fails
  await assertFails(buyerDb.collection("products").get());
});

test("Cart & WhatsApp Orders: owner-scoped CRUD and immutable order records", async () => {
  const buyerDb = testEnv.authenticatedContext(BUYER_UID).firestore();
  const otherDb = testEnv.authenticatedContext(OTHER_UID).firestore();
  const now = pastDate(5000);

  const cartItem = {
    userId: BUYER_UID,
    productId: "prod_1",
    title: "Vestido Midi Lino Coral",
    sellerId: SELLER_UID,
    sellerName: "Boutique El Malecón",
    sellerWhatsapp: "+5355551234",
    selectedSize: "M",
    quantity: 1,
    priceUsd: 19.2,
    priceCup: 6144,
    imageUrl: "preset://dress",
    createdAt: now,
    updatedAt: now,
  };

  await assertSucceeds(
    buyerDb.collection("users").doc(BUYER_UID).collection("cart").doc("prod_1_M").set(cartItem)
  );
  await assertSucceeds(
    buyerDb.collection("users").doc(BUYER_UID).collection("cart").doc("prod_1_M").update({
      quantity: 2,
      updatedAt: pastDate(1000),
    })
  );
  await assertSucceeds(buyerDb.collection("users").doc(BUYER_UID).collection("cart").get());

  // Cross-user cart access fails
  await assertFails(otherDb.collection("users").doc(BUYER_UID).collection("cart").get());
  await assertFails(
    otherDb.collection("users").doc(BUYER_UID).collection("cart").doc("prod_1_M").delete()
  );

  // Order creation & immutability
  const orderPayload = {
    userId: BUYER_UID,
    sellerId: SELLER_UID,
    sellerName: "Boutique El Malecón",
    sellerWhatsapp: "+5355551234",
    currency: "CUP",
    totalUsd: 38.4,
    totalCup: 12288,
    itemCount: 2,
    itemsSummary: "2x Vestido Midi Lino Coral (M)",
    whatsappMessage: "¡Hola Boutique El Malecón! Pedido desde HabanaModa...",
    status: "SENT_WHATSAPP",
    createdAt: now,
    updatedAt: now,
  };

  await assertSucceeds(
    buyerDb.collection("users").doc(BUYER_UID).collection("orders").doc("order_1").set(orderPayload)
  );
  await assertSucceeds(buyerDb.collection("users").doc(BUYER_UID).collection("orders").get());

  // Orders are immutable (update forbidden)
  await assertFails(
    buyerDb.collection("users").doc(BUYER_UID).collection("orders").doc("order_1").update({
      totalUsd: 1.0,
      updatedAt: pastDate(500),
    })
  );
});
