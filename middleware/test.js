const { notifyOrderPlaced } = require("./orderNotification");

await notifyOrderPlaced({
  orderNo: "ORD-TEST0001",
  cart: [
    { name: "Clad tshirt", quantity: 1, size: "L", color: { name: "Black" } },
  ],
  shippingAddress: {
    name: "Test",
    phone: "07",
    city: "In-store",
    shippingType: "pickup",
  },
  phoneNumber: "0726327352", // your number
  totalPrice: 1500,
  paymentMethod: "mpesa",
});
