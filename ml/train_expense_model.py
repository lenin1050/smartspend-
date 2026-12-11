#!/usr/bin/env python3
"""Train the bundled SmartSpendAI expense text classifier and export its weights."""

from __future__ import annotations

import json
from pathlib import Path

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.naive_bayes import MultinomialNB


TRAINING_DATA = {
    "Food": [
        "UPI debit paid to SWIGGY order food delivery restaurant",
        "Zomato payment for dinner restaurant meal",
        "DUNZO food delivery cafe coffee bakery",
        "Dominos pizza order restaurant bill",
        "payment at Starbucks cafe coffee",
        "restaurant dining bill lunch dosa idli",
        "food order from EatSure takeaway",
        "UPI payment to restaurant for groceries snacks",
        "KFC India chicken meal food order",
        "BigBasket grocery vegetables fruits milk rice dal",
        "DMart supermarket groceries household provisions",
        "Blinkit quick commerce groceries vegetables",
        "Zepto grocery order milk bread eggs",
        "Reliance Fresh supermarket food produce",
        "More Retail groceries monthly household supplies",
        "local kirana store rice flour vegetables",
        "Swiggy Instamart grocery order essentials",
        "Nature Basket fruits vegetables grocery purchase",
        "canteen meal tiffin lunch food",
        "bakery cake bread pastry purchase",
        "UPI payment to chai tea coffee shop",
        "hotel restaurant food bill breakfast",
        "Cappuccino cafe espresso coffee drink",
        "Avocado toast cafe breakfast restaurant meal",
        "Chocolate brownie bakery dessert sweet treat",
        "Fresh sandwich cafe food takeaway",
    ],
    "Travel": [
        "IRCTC train ticket booking railway travel",
        "Uber India cab ride fare",
        "Ola Cabs trip transport payment",
        "Rapido bike taxi ride fare",
        "Namma Metro card recharge travel",
        "Delhi Metro smart card top up",
        "FASTag toll plaza highway travel",
        "Indian Oil petrol pump fuel payment",
        "HPCL fuel station diesel petrol",
        "Bharat Petroleum fuel purchase",
        "RedBus bus ticket booking",
        "MakeMyTrip flight hotel travel booking",
        "airport taxi cab ride",
        "parking fee vehicle travel",
        "Chennai MRTS train ticket",
        "local bus ticket transport",
        "railway reservation passenger ticket",
        "vehicle service toll road payment",
        "Rapido auto ride UPI payment",
        "Uber trip completed card charged",
    ],
    "Bills": [
        "TNEB electricity bill payment Tamil Nadu power",
        "BESCOM electricity bill Bangalore power",
        "Jio postpaid mobile recharge bill",
        "Airtel broadband monthly internet bill",
        "Vi Vodafone mobile bill payment",
        "BSNL landline telephone bill",
        "gas cylinder booking LPG bill",
        "water utility bill municipal payment",
        "monthly house rent bank transfer",
        "ACT Fibernet internet subscription bill",
        "Tata Power electricity bill",
        "MSEB power bill Maharashtra",
        "JioFiber broadband bill payment",
        "DTH television recharge Tata Play",
        "property tax municipal bill",
        "insurance premium policy bill payment",
        "credit card bill payment",
        "loan EMI monthly installment payment",
        "electricity account bill paid online",
        "Airtel prepaid recharge mobile service",
    ],
    "Shopping": [
        "Amazon India shopping order purchase",
        "Flipkart online shopping electronics order",
        "Myntra fashion clothing apparel purchase",
        "Ajio shoes clothing shopping order",
        "Meesho online shopping household products",
        "Croma electronics mobile laptop purchase",
        "Reliance Digital appliance shopping",
        "Decathlon sports gear shopping",
        "IKEA furniture home goods purchase",
        "Lifestyle store clothing fashion shopping",
        "Shoppers Stop mall retail purchase",
        "Nykaa cosmetics beauty products order",
        "Amazon Pay purchase household item",
        "online order phone accessories",
        "shopping mall clothing and shoes",
        "laptop computer electronics store bill",
        "home decor furniture purchase",
        "Myntra kurta fashion purchase",
        "Flipkart appliance order delivered",
        "retail store purchase card transaction",
        "Reusable coffee cup kitchenware shopping purchase",
        "Insulated travel mug household goods order",
        "Coffee tumbler reusable cup online shopping",
        "Kitchen utensils cookware household purchase",
    ],
    "Health": [
        "Apollo Pharmacy medicine prescription purchase",
        "Apollo Hospitals clinic consultation bill",
        "MedPlus pharmacy medicines health",
        "Netmeds online medicine order",
        "PharmEasy healthcare pharmacy order",
        "diagnostic lab blood test health bill",
        "hospital medical treatment payment",
        "doctor consultation clinic fee",
        "health insurance medical claim",
        "dentist dental clinic appointment bill",
        "medical store tablets prescription",
        "1mg medicine pharmacy purchase",
        "hospital pharmacy medicine payment",
        "fitness gym membership health",
        "pathology test laboratory fee",
        "eye clinic medical checkup",
        "Apollo clinic doctor appointment",
    ],
    "Entertainment": [
        "Netflix monthly streaming subscription",
        "Spotify premium music subscription",
        "BookMyShow cinema movie tickets",
        "PVR INOX movie theatre tickets",
        "YouTube Premium subscription payment",
        "gaming app online game purchase",
        "concert music event ticket booking",
        "SonyLIV streaming subscription",
        "Hotstar Disney streaming plan",
        "Prime Video entertainment subscription",
        "theme park amusement entertainment ticket",
        "movie popcorn theatre purchase",
        "Gaana music premium subscription",
        "Zee5 OTT subscription payment",
        "online game credits entertainment",
        "live show event ticket payment",
    ],
    "Transfer": [
        "UPI transfer sent to friend",
        "NEFT fund transfer to account",
        "IMPS money transfer to beneficiary",
        "RTGS bank transfer payment",
        "sent money to family via UPI",
        "self transfer between own accounts",
        "received UPI payment from contact",
        "bank transfer to savings account",
        "cash withdrawal from ATM",
        "ATM cash withdrawal transaction",
        "money sent using PhonePe UPI",
        "Google Pay transfer to VPA",
        "funds transferred to account number",
        "UPI collect request paid to person",
        "bank account deposit cash",
        "salary credited to bank account",
        "refund received from merchant",
        "transfer to landlord bank account",
    ],
    "Other": [
        "bank service charge debit transaction fee",
        "account maintenance charge bank fee",
        "miscellaneous payment transaction",
        "cash deposit at bank branch",
        "donation charity contribution payment",
        "school tuition education fee",
        "college course fees education payment",
        "legal services professional fee",
        "courier delivery service charge",
        "pet supplies veterinary service",
        "repair maintenance service bill",
        "government service fee payment",
        "UPI payment to local service provider",
        "subscription service miscellaneous charge",
        "tax payment government treasury",
        "document registration fee",
        "professional consultation service",
    ],
}


def main() -> None:
    texts: list[str] = []
    labels: list[str] = []
    for label, examples in TRAINING_DATA.items():
        texts.extend(examples)
        labels.extend([label] * len(examples))

    vectorizer = TfidfVectorizer(
        lowercase=True,
        strip_accents="unicode",
        token_pattern=r"(?u)\b[a-zA-Z0-9][a-zA-Z0-9]+\b",
        ngram_range=(1, 2),
        sublinear_tf=False,
        norm="l2",
    )
    features = vectorizer.fit_transform(texts)
    classifier = MultinomialNB(alpha=0.15)
    classifier.fit(features, labels)

    model = {
        "version": 1,
        "classes": classifier.classes_.tolist(),
        "vocabulary": vectorizer.vocabulary_,
        "idf": vectorizer.idf_.tolist(),
        "classLogProb": classifier.feature_log_prob_.tolist(),
        "classLogPrior": classifier.class_log_prior_.tolist(),
        "trainingExamples": len(texts),
    }

    output_path = Path(__file__).resolve().parents[1] / "src" / "data" / "nbModelWeights.json"
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(model, separators=(",", ":"), ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Trained on {len(texts)} examples across {len(classifier.classes_)} categories.")
    print(f"Exported {len(vectorizer.vocabulary_)} TF-IDF features to {output_path}.")


if __name__ == "__main__":
    main()
